"use client";
import { useState } from "react";

export function SupportAttachmentControl({ endpoint, message, refresh }: {
  endpoint: string;
  message: { id: string; attachmentId?: string | null; canAttach?: boolean };
  refresh: () => void;
}) {
  const [busy,setBusy] = useState(false);
  const [feedback,setFeedback] = useState("");
  async function upload(file: File) {
    if (file.size > 262144 || !file.size) {setFeedback("El archivo debe pesar entre 1 byte y 256 KiB."); return;}
    setBusy(true); setFeedback("");
    try {
      const response = await fetch(endpoint+"?messageId="+encodeURIComponent(message.id), {
        method:"POST",headers:{"Content-Type":"application/octet-stream"},body:file,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "No se pudo cargar el archivo.");
      }
      refresh(); setFeedback("Adjunto guardado.");
    } catch (error) {setFeedback(error instanceof Error ? error.message : "No se pudo cargar el archivo.");}
    finally {setBusy(false);}
  }
  return <div className="mt-2 text-xs">
    {message.attachmentId ? <a className="underline text-amber-200" download href={endpoint+"?id="+encodeURIComponent(message.attachmentId)}>Descargar adjunto privado</a> :
      message.canAttach && <label className="text-[#a19d94] flex flex-col gap-1">
        Adjuntar PNG o JPEG (máx. 256 KiB)
        <input aria-label="Adjuntar imagen" type="file" accept="image/png,image/jpeg" disabled={busy} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value="";if(file)void upload(file);}} />
      </label>}
    {feedback && <p role="status">{feedback}</p>}
  </div>;
}
