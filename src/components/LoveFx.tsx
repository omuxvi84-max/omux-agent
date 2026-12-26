/** Glowing sparks and flying splash colours for love mode and the gate screens. */
export default function LoveFx({ dense = false }: { dense?: boolean }) {
  const sparks = dense ? 16 : 10;
  const splashes = dense ? 7 : 5;
  return (
    <div className={`love-fx${dense ? ' dense' : ''}`} aria-hidden="true">
      {Array.from({ length: sparks }, (_, i) => <i key={`spark-${i}`} className="love-spark" style={{ '--i': i } as never} />)}
      {Array.from({ length: splashes }, (_, i) => <i key={`splash-${i}`} className="love-splash" style={{ '--i': i } as never} />)}
    </div>
  );
}
