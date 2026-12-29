export function Progress({ label, percent }: { label: string; percent?: number | undefined }) {
  return <progress className="ui-progress" aria-label={label} max={100} value={percent} />
}
