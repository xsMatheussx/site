"use client";

import { useMemo } from "react";
import { qrMatrix } from "../../lib/qr";

/**
 * QR code do TOTP desenhado localmente como SVG (nenhum serviço externo
 * recebe o segredo). Fundo branco e margem de 4 módulos para leitura
 * confiável em qualquer tema.
 */
export default function TotpQrCode({ value, size = 208 }: { value: string; size?: number }) {
  const path = useMemo(() => {
    try {
      const matrix = qrMatrix(value);
      const quiet = 4;
      let d = "";
      matrix.forEach((row, y) => {
        row.forEach((dark, x) => {
          if (dark) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
        });
      });
      return { d, extent: matrix.length + quiet * 2 };
    } catch {
      return null;
    }
  }, [value]);

  if (!path) return null;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${path.extent} ${path.extent}`}
      role="img"
      aria-label="QR code para configurar o aplicativo autenticador"
      style={{ background: "#fff", borderRadius: 12, padding: 0, maxWidth: "100%", height: "auto" }}
    >
      <rect width={path.extent} height={path.extent} fill="#fff" />
      <path d={path.d} fill="#000" />
    </svg>
  );
}
