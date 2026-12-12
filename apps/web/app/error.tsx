'use client';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main style={{ minHeight: '60vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}>
      <div>
        <h1>Algo deu errado por aqui.</h1>
        <p>Tenta de novo — se continuar, volta daqui a pouco.</p>
        <button type="button" onClick={reset}>Tentar novamente</button>
      </div>
    </main>
  );
}
