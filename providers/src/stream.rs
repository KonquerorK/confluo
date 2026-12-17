//! Décodage des flux : octets → lignes → événements SSE, puis pilotage d'un
//! décodeur propre au provider qui produit des `ChatChunk`.
//!
//! Garanties :
//! - UTF-8 correct même si un caractère est coupé entre deux paquets ;
//! - `Usage` puis `Finish` émis en **dernier** (via `flush`) ;
//! - fin de flux inattendue → dernier élément `Err(Network)` ;
//! - le flux possède la réponse HTTP : le dropper annule la requête.

use std::collections::VecDeque;

use bytes::Bytes;
use confluo_core::{ChatChunk, ChatResponse, ChatStream, ContentBlock, ProviderError};
use futures::stream::{self, BoxStream};
use futures::{Stream, StreamExt};

use crate::http::map_reqwest;

/// Découpe un flux d'octets en lignes (sans `\n` ni `\r` final).
pub fn lines<S>(input: S) -> BoxStream<'static, Result<String, ProviderError>>
where
    S: Stream<Item = Result<Bytes, reqwest::Error>> + Send + 'static,
{
    struct St {
        inner: BoxStream<'static, Result<Bytes, reqwest::Error>>,
        buf: Vec<u8>,
        ready: VecDeque<String>,
        done: bool,
    }
    fn take_line(raw: &[u8]) -> String {
        let raw = raw.strip_suffix(b"\r").unwrap_or(raw);
        String::from_utf8_lossy(raw).into_owned()
    }
    let st = St {
        inner: input.boxed(),
        buf: Vec::new(),
        ready: VecDeque::new(),
        done: false,
    };
    stream::unfold(st, |mut st| async move {
        loop {
            if let Some(l) = st.ready.pop_front() {
                return Some((Ok(l), st));
            }
            if st.done {
                return None;
            }
            match st.inner.next().await {
                Some(Ok(bytes)) => {
                    st.buf.extend_from_slice(&bytes);
                    while let Some(pos) = st.buf.iter().position(|b| *b == b'\n') {
                        let line: Vec<u8> = st.buf.drain(..=pos).collect();
                        st.ready.push_back(take_line(&line[..line.len() - 1]));
                    }
                }
                Some(Err(e)) => {
                    st.done = true;
                    return Some((Err(map_reqwest(e)), st));
                }
                None => {
                    st.done = true;
                    if !st.buf.is_empty() {
                        let rest = std::mem::take(&mut st.buf);
                        st.ready.push_back(take_line(&rest));
                    }
                }
            }
        }
    })
    .boxed()
}

/// Événement Server-Sent Events.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    pub event: Option<String>,
    pub data: String,
}

/// Regroupe des lignes en événements SSE (spécification WHATWG simplifiée :
/// champs `event` et `data`, commentaires `:` ignorés).
pub fn sse_events(
    lines: BoxStream<'static, Result<String, ProviderError>>,
) -> BoxStream<'static, Result<SseEvent, ProviderError>> {
    struct St {
        lines: BoxStream<'static, Result<String, ProviderError>>,
        event: Option<String>,
        data: Vec<String>,
        done: bool,
    }
    impl St {
        fn dispatch(&mut self) -> Option<SseEvent> {
            let event = self.event.take();
            if self.data.is_empty() {
                return None;
            }
            let data = std::mem::take(&mut self.data).join("\n");
            Some(SseEvent { event, data })
        }
    }
    let st = St {
        lines,
        event: None,
        data: Vec::new(),
        done: false,
    };
    stream::unfold(st, |mut st| async move {
        loop {
            if st.done {
                return None;
            }
            match st.lines.next().await {
                Some(Ok(line)) => {
                    if line.is_empty() {
                        if let Some(ev) = st.dispatch() {
                            return Some((Ok(ev), st));
                        }
                        continue;
                    }
                    if line.starts_with(':') {
                        continue;
                    }
                    let (field, value) = match line.split_once(':') {
                        Some((f, v)) => (f, v.strip_prefix(' ').unwrap_or(v)),
                        None => (line.as_str(), ""),
                    };
                    match field {
                        "data" => st.data.push(value.to_string()),
                        "event" => st.event = Some(value.to_string()),
                        _ => {}
                    }
                }
                Some(Err(e)) => {
                    st.done = true;
                    return Some((Err(e), st));
                }
                None => {
                    st.done = true;
                    if let Some(ev) = st.dispatch() {
                        return Some((Ok(ev), st));
                    }
                    return None;
                }
            }
        }
    })
    .boxed()
}

/// Décodeur à état propre à un provider.
pub trait ChunkDecoder: Send + 'static {
    type Input: Send + 'static;

    /// Traduit un élément d'entrée en zéro, un ou plusieurs chunks.
    fn decode(&mut self, input: Self::Input) -> Result<Vec<ChatChunk>, ProviderError>;

    /// Marqueur terminal reçu (`[DONE]`, `message_stop`, `done: true`) :
    /// on cesse de lire.
    fn is_done(&self) -> bool;

    /// Une fin de flux sans marqueur terminal est acceptable (ex. raison de fin
    /// déjà reçue chez un serveur compatible qui n'envoie pas `[DONE]`).
    fn eof_ok(&self) -> bool {
        self.is_done()
    }

    /// Chunks retenus à émettre en dernier (`Usage`, `Finish`).
    fn flush(&mut self) -> Vec<ChatChunk>;
}

/// Pilote un décodeur sur un flux d'entrée et produit un `ChatStream`.
pub fn drive<D>(
    input: BoxStream<'static, Result<D::Input, ProviderError>>,
    decoder: D,
) -> ChatStream
where
    D: ChunkDecoder,
{
    struct St<D: ChunkDecoder> {
        input: BoxStream<'static, Result<D::Input, ProviderError>>,
        decoder: D,
        pending: VecDeque<Result<ChatChunk, ProviderError>>,
        ended: bool,
    }
    let st = St {
        input,
        decoder,
        pending: VecDeque::new(),
        ended: false,
    };
    Box::pin(stream::unfold(st, |mut st| async move {
        loop {
            if let Some(item) = st.pending.pop_front() {
                return Some((item, st));
            }
            if st.ended {
                return None;
            }
            match st.input.next().await {
                Some(Ok(x)) => match st.decoder.decode(x) {
                    Ok(chunks) => {
                        st.pending.extend(chunks.into_iter().map(Ok));
                        if st.decoder.is_done() {
                            st.ended = true;
                            st.pending.extend(st.decoder.flush().into_iter().map(Ok));
                        }
                    }
                    Err(e) => {
                        st.ended = true;
                        st.pending.push_back(Err(e));
                    }
                },
                Some(Err(e)) => {
                    st.ended = true;
                    st.pending.push_back(Err(e));
                }
                None => {
                    st.ended = true;
                    if st.decoder.eof_ok() {
                        st.pending.extend(st.decoder.flush().into_iter().map(Ok));
                    } else {
                        st.pending.push_back(Err(ProviderError::Network(
                            "flux interrompu avant la fin de la réponse".into(),
                        )));
                    }
                }
            }
        }
    }))
}

/// Convertit une réponse non streamée en la même séquence de chunks qu'un flux
/// (utilisé quand un serveur répond en JSON complet malgré `stream: true`).
pub fn response_chunks(resp: ChatResponse) -> Vec<ChatChunk> {
    let mut out = Vec::new();
    let mut tool_index = 0u32;
    for b in resp.message.content {
        match b {
            ContentBlock::Text { text } if !text.is_empty() => {
                out.push(ChatChunk::TextDelta { text })
            }
            ContentBlock::Thinking { text, .. } if !text.is_empty() => {
                out.push(ChatChunk::ThinkingDelta { text })
            }
            ContentBlock::ToolUse { id, name, input } => {
                out.push(ChatChunk::ToolCallDelta {
                    index: tool_index,
                    id: Some(id),
                    name: Some(name),
                    arguments_delta: input.to_string(),
                });
                tool_index += 1;
            }
            _ => {}
        }
    }
    if let Some(usage) = resp.usage {
        out.push(ChatChunk::Usage { usage });
    }
    out.push(ChatChunk::Finish {
        reason: resp.finish_reason,
    });
    out
}

/// Flux immédiat à partir de chunks déjà connus.
pub fn chunks_stream(chunks: Vec<ChatChunk>) -> ChatStream {
    Box::pin(stream::iter(chunks.into_iter().map(Ok)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes_stream(
        parts: &[&'static [u8]],
    ) -> impl Stream<Item = Result<Bytes, reqwest::Error>> + Send + 'static {
        let v: Vec<Result<Bytes, reqwest::Error>> =
            parts.iter().map(|p| Ok(Bytes::from_static(p))).collect();
        stream::iter(v)
    }

    #[tokio::test]
    async fn lines_handle_split_utf8_and_crlf() {
        // "é" = 0xC3 0xA9 coupé entre deux paquets.
        let s = lines(bytes_stream(&[b"ab\xC3", b"\xA9\r\nsecond", b"\nlast"]));
        let got: Vec<String> = s.map(|r| r.expect("ok")).collect().await;
        assert_eq!(got, vec!["abé", "second", "last"]);
    }

    #[tokio::test]
    async fn sse_parsing() {
        let raw: &'static [u8] =
            b": comment\nevent: ping\ndata: {}\n\ndata: a\ndata: b\n\ndata:[DONE]\n\ndata: tail";
        let evs: Vec<SseEvent> = sse_events(lines(bytes_stream(&[raw])))
            .map(|r| r.expect("ok"))
            .collect()
            .await;
        assert_eq!(
            evs,
            vec![
                SseEvent {
                    event: Some("ping".into()),
                    data: "{}".into()
                },
                SseEvent {
                    event: None,
                    data: "a\nb".into()
                },
                SseEvent {
                    event: None,
                    data: "[DONE]".into()
                },
                SseEvent {
                    event: None,
                    data: "tail".into()
                },
            ]
        );
    }

    struct Echo {
        done: bool,
    }
    impl ChunkDecoder for Echo {
        type Input = String;
        fn decode(&mut self, input: String) -> Result<Vec<ChatChunk>, ProviderError> {
            if input == "END" {
                self.done = true;
                return Ok(vec![]);
            }
            Ok(vec![ChatChunk::TextDelta { text: input }])
        }
        fn is_done(&self) -> bool {
            self.done
        }
        fn flush(&mut self) -> Vec<ChatChunk> {
            vec![ChatChunk::Finish {
                reason: confluo_core::FinishReason::Stop,
            }]
        }
    }

    #[tokio::test]
    async fn drive_flushes_at_end_and_detects_truncation() {
        let ok = lines(bytes_stream(&[b"a\nEND\nignored\n"]));
        let items: Vec<_> = drive(ok, Echo { done: false }).collect().await;
        assert_eq!(items.len(), 2);
        assert!(matches!(items[1], Ok(ChatChunk::Finish { .. })));

        let cut = lines(bytes_stream(&[b"a\nb"]));
        let items: Vec<_> = drive(cut, Echo { done: false }).collect().await;
        assert_eq!(items.len(), 3);
        assert!(matches!(items[2], Err(ProviderError::Network(_))));
    }
}
