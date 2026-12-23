"use client";
import { useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { normalizeRedemptionCode } from "@/modules/loyalty/qr";
type Detector = { detect(video: HTMLVideoElement): Promise<{ rawValue: string }[]> };
type DetectorConstructor = new (options: { formats: string[] }) => Detector;
export function LoyaltyQrScanner({
  disabled,
  onScan,
}: {
  disabled: boolean;
  onScan: (code: string) => void;
}) {
  const [open, setOpen] = useState(false),
    [message, setMessage] = useState("");
  const video = useRef<HTMLVideoElement>(null),
    callback = useRef(onScan);
  useEffect(() => {
    callback.current = onScan;
  }, [onScan]);
  useEffect(() => {
    if (disabled) {
      setOpen(false);
      return;
    }
    if (!open) return;
    const el = video.current;
    let active = true,
      stream: MediaStream | undefined,
      timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (!active) return;
      active = false;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      if (el && el.srcObject === stream) el.srcObject = null;
    };
    const onVisibility = () => {
      if (document.visibilityState !== "visible") {
        stop();
        setOpen(false);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    async function start() {
      if (document.visibilityState !== "visible") {
        onVisibility();
        return;
      }
      const Barcode = (window as unknown as { BarcodeDetector?: DetectorConstructor })
        .BarcodeDetector;
      if (!Barcode || !navigator.mediaDevices?.getUserMedia) {
        setMessage(
          "La cámara QR no es compatible con este navegador. Usa un lector USB/Bluetooth o pega el código.",
        );
        return;
      }
      try {
        const detector = new Barcode({ formats: ["qr_code"] });
        const newStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (!active) {
          newStream.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = newStream;
        if (!el) {
          stop();
          return;
        }
        el.srcObject = stream;
        await el.play();
        const tick = async () => {
          if (!active) return;
          try {
            if (el.readyState >= 2) {
              const codes = await detector.detect(el);
              if (!active) return;
              if (codes.length) {
                // Never choose between multiple visible codes automatically.
                const code = codes.length === 1 ? normalizeRedemptionCode(codes[0].rawValue) : null;
                if (code) {
                  stop();
                  setOpen(false);
                  callback.current(code);
                  return;
                }
                setMessage(
                  codes.length > 1
                    ? "Presenta un solo QR."
                    : "No es un QR de canje. Solicita un código BT- o BC- desde el portal.",
                );
              }
            }
          } catch {
            if (active) {
              stop();
              setMessage("No se pudo leer el QR. Usa un lector o pega el código.");
            }
            return;
          }
          if (active) timer = setTimeout(tick, 250);
        };
        void tick();
      } catch {
        if (active) {
          stop();
          setMessage(
            "No se pudo abrir la cámara. Revisa los permisos o utiliza un lector/entrada manual.",
          );
        }
      }
    }
    void start();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, [open, disabled]);
  return (
    <div className="space-y-2">
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open && !disabled}
        onClick={() => {
          setMessage("");
          setOpen((v) => !v);
        }}
        className="btn-ghost rounded px-3 py-2 text-xs inline-flex gap-2 items-center"
      >
        {open ? <X size={16} /> : <Camera size={16} />}{" "}
        {open ? "Cerrar cámara" : "Escanear QR con cámara"}
      </button>
      {open && !disabled && (
        <div className="rounded-lg bg-black/40 border border-white/10 p-2">
          <video
            ref={video}
            autoPlay
            muted
            playsInline
            className="max-h-56 w-full rounded object-contain"
            aria-label="Visor de cámara QR"
          />
          <p role="status" className="text-xs text-[#a19d94] mt-2">
            {message || "Presenta el código de recompensa o cupón en el visor."}
          </p>
        </div>
      )}
      <p className="text-xs text-[#a19d94]">
        También puedes escanear con un lector USB/Bluetooth en el campo de código.
      </p>
    </div>
  );
}
