"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import styles from "../../login/Login.module.css";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

function ConfirmEmail() {
  const token = useSearchParams().get("token") || "";
  const [state, setState] = useState<"loading" | "ok" | "error">(
    token ? "loading" : "error",
  );

  useEffect(() => {
    if (!token) return;
    fetch(`${API}/account/email-change/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    })
      .then((r) => setState(r.ok ? "ok" : "error"))
      .catch(() => setState("error"));
  }, [token]);

  return (
    <main className={styles.login}>
      <div className={styles.content}>
        <div className={styles.card}>
          <span className={styles.badge}>Conta TZ Store</span>
          <h1 className={styles.title}>
            {state === "loading" && "Confirmando seu novo e-mail…"}
            {state === "ok" && "Novo e-mail confirmado!"}
            {state === "error" && "Link inválido ou expirado."}
          </h1>
          <p>
            {state === "ok"
              ? "Seu e-mail foi atualizado. Entre novamente com o novo endereço."
              : state === "error"
                ? "Peça um novo link na área de segurança ou entre na sua conta."
                : "Só um instante."}
          </p>
          <Link href="/login">Ir para o login</Link>
        </div>
      </div>
    </main>
  );
}

export default function ConfirmEmailPage() {
  return (
    <Suspense>
      <ConfirmEmail />
    </Suspense>
  );
}
