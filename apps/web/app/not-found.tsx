import Link from 'next/link';

export default function NotFound() {
  return (
    <main style={{ minHeight: '60vh', display: 'grid', placeItems: 'center', padding: 24, textAlign: 'center' }}>
      <div>
        <h1>Página não encontrada.</h1>
        <p>O link pode ter mudado ou o produto saiu do ar.</p>
        <Link href="/marketplace">Ver o marketplace</Link>
      </div>
    </main>
  );
}
