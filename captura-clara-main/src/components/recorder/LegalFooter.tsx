import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

const year = 2026;

export function LegalFooter() {
  return (
    <footer className="mx-auto flex w-full max-w-5xl flex-col items-center justify-between gap-2 px-6 py-8 text-xs text-muted-foreground sm:flex-row">
      <p>© {year} Mirror. Todos los derechos reservados.</p>
      <div className="flex gap-4">
        <Dialog>
          <DialogTrigger className="hover:text-foreground">Términos de Uso</DialogTrigger>
          <DialogContent className="max-h-[80vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Términos de Uso</DialogTitle></DialogHeader>
            <div className="space-y-3 text-sm text-muted-foreground">
              <p>Al usar Mirror aceptas utilizar la herramienta de forma legal y responsable. Eres el único responsable del contenido que grabes y de contar con el permiso de las personas o titulares del material que aparezca en tus grabaciones.</p>
              <p>El servicio se ofrece "tal cual", sin garantías de ningún tipo. No nos hacemos responsables de pérdidas de datos o grabaciones.</p>
              <p><strong className="text-foreground">Propiedad intelectual:</strong> el diseño, el código, la marca Mirror y todos los elementos de esta aplicación son propiedad de sus titulares y están protegidos. Queda prohibida su copia, reproducción o distribución sin autorización expresa. Todos los derechos reservados.</p>
              <p>Las grabaciones que crees te pertenecen a ti.</p>
            </div>
          </DialogContent>
        </Dialog>
        <Dialog>
          <DialogTrigger className="hover:text-foreground">Política de Privacidad</DialogTrigger>
          <DialogContent className="max-h-[80vh] overflow-y-auto">
            <DialogHeader><DialogTitle>Política de Privacidad</DialogTitle></DialogHeader>
            <div className="space-y-3 text-sm text-muted-foreground">
              <p>Tus grabaciones se procesan localmente en tu dispositivo y no se suben a nuestros servidores. En la aplicación de escritorio, la traducción online está activada inicialmente; mientras esté activa, el texto detectado por el OCR nativo de Windows puede enviarse a Google Translate. Puedes desactivarla en el panel. El vídeo, audio y captura de pantalla no se envían al servicio de traducción.</p>
              <p>Los permisos de pantalla, micrófono y cámara los solicita tu navegador y solo se usan mientras grabas. Puedes revocarlos en cualquier momento desde la configuración del navegador.</p>
              <p>Solo guardamos en tu dispositivo tu preferencia de tema (claro u oscuro).</p>
              <p><strong className="text-foreground">Propiedad intelectual:</strong> el contenido y software de Mirror están protegidos. Todos los derechos reservados.</p>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </footer>
  );
}
