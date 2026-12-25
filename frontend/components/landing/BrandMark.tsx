/**
 * Square brand mark for the generated icon and social images (next/og), which
 * only understand inline styles. Full-bleed so it also works as a maskable icon.
 */
export function BrandMark({ size }: { size: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#f97316',
        color: '#ffffff',
        fontSize: Math.round(size * 0.62),
        fontWeight: 700,
      }}
    >
      S
    </div>
  );
}
