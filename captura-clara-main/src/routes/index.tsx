import { createFileRoute } from "@tanstack/react-router";
import { Recorder } from "@/components/recorder/Recorder";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Mirror — Grabador de pantalla gratis en tu navegador" },
      { name: "description", content: "Graba tu pantalla con audio, micrófono y cámara. Sin marcas de agua, sin instalar nada y 100% privado." },
      { property: "og:title", content: "Mirror — Grabador de pantalla" },
      { property: "og:description", content: "Graba tu pantalla con audio, micrófono y cámara, directamente en tu navegador." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Recorder,
});
