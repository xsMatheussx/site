"use client";

import Image from "next/image";
import Link from "next/link";
import { FormEvent, useEffect, useRef, useState } from "react";
import styles from "./ZedAssistant.module.css";
import { brl, StoreProduct } from "./storefront";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001/api/v1";

type Msg = { from: "zed" | "user"; text: string; products?: StoreProduct[] };

const GENRES: Record<string, string[]> = {
  rpg: ["rpg"], corrida: ["corrida", "racing"], terror: ["terror", "horror"],
  tiro: ["tiro", "shooter", "fps"], luta: ["luta", "fighting"], esporte: ["esporte", "sports"],
  aventura: ["aventura", "adventure"], estrategia: ["estratégia", "estrategia", "strategy"],
  coop: ["coop", "cooperativo"], zumbi: ["zumbi", "zombie"],
};

function parseBudget(text: string): number | null {
  const m = text.match(/(?:até|ate|max(?:imo)?|menos de)\s*(?:r\$\s*)?(\d+(?:[.,]\d+)?)/i);
  return m ? Math.round(parseFloat(m[1].replace(",", ".")) * 100) : null;
}

/** Zed — mascote 2D fiel animado, chat respondendo do catálogo real. */
export default function ZedAssistant() {
  const [open, setOpen] = useState(false);
  const [pose, setPose] = useState<"idle" | "wave" | "thumbs">("idle");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([
    { from: "zed", text: "Fala! Sou o Zed. Me pede um gênero e orçamento, tipo “RPG até 50 reais”, que eu acho no catálogo pra ti." },
  ]);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [msgs, open]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
  }, [open]);

  function toggle() {
    if (!open) {
      setPose("wave");
      setTimeout(() => setPose("idle"), 2200);
    }
    setOpen((v) => !v);
  }

  async function searchCatalog(query: string): Promise<StoreProduct[]> {
    const res = await fetch(`${API}/products?limit=60&sort=rating_desc`);
    if (!res.ok) return [];
    const json = await res.json().catch(() => null);
    const all: StoreProduct[] = Array.isArray(json?.data) ? json.data : [];
    const lower = query.toLowerCase();
    const budget = parseBudget(lower);
    const genreKeys = Object.entries(GENRES)
      .filter(([key, aliases]) => lower.includes(key) || aliases.some((a) => lower.includes(a)))
      .flatMap(([, aliases]) => aliases);
    const words = lower.split(/\W+/).filter((w) => w.length > 3);
    return all
      .filter((p) => {
        const price = p.offers?.[0]?.price;
        if (budget !== null && (typeof price !== "number" || price > budget)) return false;
        if (genreKeys.length) {
          const hay = `${p.category || ""} ${p.name} ${p.description || ""}`.toLowerCase();
          if (!genreKeys.some((g) => hay.includes(g))) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const score = (p: StoreProduct) =>
          words.filter((w) => p.name.toLowerCase().includes(w)).length * 10 +
          (p.rating?.average ?? 0);
        return score(b) - score(a);
      })
      .slice(0, 4);
  }

  async function ask(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setMsgs((m) => [...m, { from: "user", text: q }]);
    setInput("");
    setBusy(true);
    try {
      const lower = q.toLowerCase();
      let reply: Msg;
      if (/(suporte|ajuda|problema|reembolso|key|ativar|ativação|steam|entrega)/.test(lower) && !/(até|ate)\s*\d/.test(lower)) {
        reply = {
          from: "zed",
          text: "Compra aprovada, a key fica na tua biblioteca da conta, mascarada até tu revelar. Key Steam ativa no cliente Steam; Minecraft é key Microsoft PC, ativa em minecraft.net/redeem. Se travar em algo, abre um chamado pelo suporte da conta que a gente resolve.",
        };
      } else if (/(oferta|promoção|promocao|desconto|barato)/.test(lower)) {
        const products = await searchCatalog(q);
        reply = products.length
          ? { from: "zed", text: "Separei essas opções do catálogo pra ti:", products }
          : { from: "zed", text: "Não achei oferta nesse recorte agora. Tenta um gênero ou orçamento, tipo “corrida até 80 reais”." };
      } else {
        const products = await searchCatalog(q);
        reply = products.length
          ? { from: "zed", text: "Achei esses no catálogo real da loja:", products }
          : { from: "zed", text: "Não encontrei nada nesse recorte. Tenta outro gênero ou sobe um pouco o orçamento." };
      }
      setMsgs((m) => [...m, reply]);
      if (reply.products?.length) {
        setPose("thumbs");
        setTimeout(() => setPose("idle"), 2200);
      }
    } catch {
      setMsgs((m) => [...m, { from: "zed", text: "Deu ruim pra consultar o catálogo agora. Tenta de novo em instantes." }]);
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void ask(input);
  }

  const poseSrc = pose === "wave" ? "/zed-wave.png" : pose === "thumbs" ? "/zed-thumbs.png" : "/zed-idle.png";

  return (
    <div className={styles.root}>
      {open ? (
        <section className={styles.panel} aria-label="Chat com o Zed">
          <header className={styles.head}>
            <Image src={poseSrc} alt="" width={44} height={50} className={styles.headZed} />
            <div>
              <strong>Zed</strong>
              <span>Assistente da TZ Store</span>
            </div>
            <button type="button" className={styles.close} onClick={() => setOpen(false)} aria-label="Fechar chat do Zed">✕</button>
          </header>
          <div ref={listRef} className={styles.list} aria-live="polite">
            {msgs.map((m, i) => (
              <div key={i} className={m.from === "zed" ? styles.zedMsg : styles.userMsg}>
                <p>{m.text}</p>
                {m.products?.map((p) => (
                  <Link key={p.id} href={`/product/${encodeURIComponent(p.slug)}`} className={styles.miniCard} onClick={() => setOpen(false)}>
                    <span>{p.name}</span>
                    <strong>{typeof p.offers?.[0]?.price === "number" ? brl(p.offers[0].price) : "Ver"}</strong>
                  </Link>
                ))}
              </div>
            ))}
            {busy ? <div className={styles.zedMsg}><p>Pensando…</p></div> : null}
          </div>
          <div className={styles.chips}>
            {["RPG até 50 reais", "Corrida até 80 reais", "Ofertas pra mim"].map((chip) => (
              <button key={chip} type="button" onClick={() => void ask(chip)} disabled={busy}>{chip}</button>
            ))}
          </div>
          <form onSubmit={onSubmit} className={styles.form}>
            <label className={styles.srOnly} htmlFor="zed-input">Perguntar ao Zed</label>
            <input
              id="zed-input" ref={inputRef} value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ex.: terror até 60 reais" autoComplete="off"
            />
            <button type="submit" disabled={busy || !input.trim()}>Enviar</button>
          </form>
        </section>
      ) : null}
      <button
        type="button" className={styles.launcher} onClick={toggle}
        aria-expanded={open} aria-label={open ? "Fechar assistente Zed" : "Abrir assistente Zed"}
      >
        <Image src={poseSrc} alt="" width={56} height={64} className={styles.launcherZed} priority={false} />
        <span>Zed</span>
      </button>
    </div>
  );
}
