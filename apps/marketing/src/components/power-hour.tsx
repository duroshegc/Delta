/** One mark for each minute of the hour. */
export function PowerHour() {
  return (
    <svg className="clock" viewBox="-160 -160 320 320" role="img" aria-label="One hour, every day">
      {Array.from({ length: 60 }, (_, i) => (
        <rect key={i} x="-3" y="-150" width="6" height={i % 5 ? 26 : 42} rx="3" transform={`rotate(${i * 6})`} style={{ animationDelay: `${i * 25}ms` }} />
      ))}
      <text y="-2" textAnchor="middle">0 delts</text>
      <text y="30" textAnchor="middle" className="small">for 60 minutes</text>
    </svg>
  );
}
