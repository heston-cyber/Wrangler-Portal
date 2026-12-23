import { useMemo } from "react";
import { encode } from "uqr";

/** A square a phone's camera reads. Dark on white in both looks: some cameras can't read it the other way round. */
export function Square({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const q = encode(text, { ecc: "M", border: 3 });
    return { size: q.size, path: q.data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ""))).join("") };
  }, [text]);
  return <svg className="square" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label={label}><rect width={size} height={size} fill="#fff" /><path d={path} fill="#000" /></svg>;
}
