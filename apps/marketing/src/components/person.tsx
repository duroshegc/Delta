/** Drawn people, so that nobody mistakes them for members. */
export type Look = {
  skin: string;
  shade: string;
  hair: string;
  top: string;
  style: "bob" | "curls" | "short" | "bun";
  beard?: boolean;
  glasses?: boolean;
};

export function Person({ look }: { look: Look }) {
  const { skin, shade, hair, top, style } = look;
  return (
    <svg className="person" viewBox="0 0 300 380" aria-hidden="true" preserveAspectRatio="xMidYMax slice">
      {style === "bob" ? <path d="M78 150C74 84 106 52 152 52s78 34 74 100c-1 34 8 62 14 82-20 14-52 14-52 14h-76s-32 0-52-14c8-22 19-48 18-84Z" fill={hair} /> : null}
      {style === "bun" ? <circle cx="150" cy="44" r="30" fill={hair} /> : null}
      {style === "curls" ? (
        <g fill={hair}>
          {[[92, 108, 34], [112, 74, 34], [150, 60, 36], [188, 74, 34], [208, 108, 34], [82, 146, 28], [218, 146, 28], [88, 182, 24], [212, 182, 24]].map(([x, y, r]) => (
            <circle key={`${x}-${y}`} cx={x} cy={y} r={r} />
          ))}
        </g>
      ) : null}
      <path d="M14 380c0-74 44-104 96-112h80c52 8 96 38 96 112Z" fill={top} />
      <path d="M122 204h56v58c0 40-56 40-56 0Z" fill={shade} />
      <circle cx="90" cy="162" r="13" fill={shade} />
      <circle cx="210" cy="162" r="13" fill={shade} />
      <path d="M92 140c0-42 24-66 58-66s58 24 58 66v26c0 40-28 68-58 68s-58-28-58-68Z" fill={skin} />
      {look.beard ? <path d="M92 158c8 18 16 24 28 24 10-6 50-6 60 0 12 0 20-6 28-24v10c0 42-28 70-58 70s-58-28-58-70Z" fill={hair} /> : null}
      <g fill={shade} opacity=".55">
        <ellipse cx="112" cy="180" rx="11" ry="7" />
        <ellipse cx="188" cy="180" rx="11" ry="7" />
      </g>
      <g className="eyes" fill="#241019">
        <ellipse cx="127" cy="156" rx="5" ry="6.5" />
        <ellipse cx="173" cy="156" rx="5" ry="6.5" />
      </g>
      <g fill="none" stroke="#241019" strokeWidth="4" strokeLinecap="round">
        <path d="M117 138q10-7 20-1M163 137q10-6 20 1" stroke={hair} strokeWidth="5" />
        <path d="M150 162q-5 14 3 16" stroke={shade} />
      </g>
      <path d="M133 197q17 9 34 0-4 15-17 15t-17-15Z" fill="#fff" stroke="#241019" strokeWidth="3" strokeLinejoin="round" />
      {look.glasses ? (
        <g fill="none" stroke="#241019" strokeWidth="4">
          <circle cx="126" cy="157" r="19" />
          <circle cx="174" cy="157" r="19" />
          <path d="M145 155q5-4 10 0" />
        </g>
      ) : null}
      {style === "short" ? <path d="M88 142c-10-54 22-86 66-84 42 0 66 30 58 84-8-6-8-22-14-34-24 6-60 2-78-14-6 18-26 24-32 48Z" fill={hair} /> : null}
      {style === "bob" ? <path d="M90 152c-2-52 24-80 62-80 36 0 60 26 58 80-10-20-22-36-32-48-20 24-58 30-88 48Z" fill={hair} /> : null}
      {style === "bun" ? <path d="M90 146c-6-52 22-82 60-82s66 30 60 82c-8-30-28-46-60-46s-52 16-60 46Z" fill={hair} /> : null}
      {style === "curls" ? (
        <g fill={hair}>
          <circle cx="116" cy="92" r="20" /><circle cx="146" cy="84" r="22" /><circle cx="180" cy="92" r="20" />
        </g>
      ) : null}
    </svg>
  );
}
