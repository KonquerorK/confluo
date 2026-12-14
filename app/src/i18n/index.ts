import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { en } from "./en";
import { fr } from "./fr";

void i18n.use(initReactI18next).init({
  resources: { fr: { translation: fr }, en: { translation: en } },
  lng: "fr",
  fallbackLng: "fr",
  supportedLngs: ["fr", "en"],
  // React échappe déjà le contenu.
  interpolation: { escapeValue: false },
  returnNull: false,
});

export default i18n;
