// Decorative menu artwork. A fixed seed keeps the garnish stable between renders.
export function Thali() {
  let seed = 29;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function scatter(
    n: number,
    radius: number,
    colors: string[],
    w: number,
    h: number,
  ) {
    return Array.from({ length: n }, (_, i) => {
      const angle = random() * 360,
        r = Math.sqrt(random()) * radius;
      return (
        <ellipse
          key={i}
          transform={`rotate(${angle}) translate(${r} 0) rotate(${random() * 180})`}
          rx={w * (0.45 + random())}
          ry={h}
          fill={colors[Math.floor(random() * colors.length)]}
        />
      );
    });
  }
  return (
    <svg className="thali" viewBox="0 -44 620 628" aria-hidden="true">
      <defs>
        <pattern
          id="cloth"
          width="26"
          height="26"
          patternUnits="userSpaceOnUse"
        >
          <rect width="26" height="26" fill="#fff4da" />
          <path
            d="M0 6.5H26M6.5 0V26"
            stroke="#cf3819"
            strokeOpacity=".48"
            strokeWidth="13"
          />
        </pattern>
        <g id="leaf" fill="#29713b" stroke="#183f22" strokeWidth="1.5">
          <path d="M0 0Q-30 -3 -30 -30Q-4 -29 0 0Z" />
          <path d="M-24 -24L4 4" stroke="#acca62" />
        </g>
        <g id="bread">
          <path
            d="M-108 79Q-128 55 -99 -36Q-90 -90 -20 -111Q14 -124 31 -91L99 72Q104 92 76 93Z"
            fill="#d78b35"
            stroke="#693018"
            strokeWidth="4"
          />
          <path
            d="M-104 66Q-115 49 -91 -35Q-78 -83 -18 -104Q10 -116 23 -87L90 74Z"
            fill="#ffdb86"
          />
          <g transform="translate(-24 2) scale(.93 1.2)">
            {scatter(
              44,
              64,
              ['#b5581b', '#f5ac42', '#873910', '#fff0b4'],
              7,
              4,
            )}
          </g>
          <path
            d="M-70 32l12 6M-8 -43l-5 9M30 44l10 -6M-60 -27l-8 7"
            stroke="#527533"
            strokeWidth="6"
          />
        </g>
        <g id="rim">
          <circle r="101" fill="#543324" stroke="#41281b" strokeWidth="3" />
          <circle
            cy="-5"
            r="98"
            fill="#fff9e3"
            stroke="#cca673"
            strokeWidth="4"
          />
        </g>
      </defs>
      <g transform="translate(318 270)">
        <rect
          x="-202"
          y="-212"
          width="404"
          height="443"
          transform="rotate(29)"
          fill="url(#cloth)"
        />
        <circle cy="12" r="233" fill="#572d16" opacity=".22" />
        <circle r="232" fill="#fff9df" stroke="#462b1b" strokeWidth="4" />
        <circle r="220" fill="#ffc848" stroke="#b63717" strokeWidth="5" />
        <circle r="208" fill="#fff0cb" stroke="#572d16" strokeWidth="3" />
        <g transform="translate(-94 -59) rotate(-21)">
          <use href="#bread" />
          <use href="#bread" transform="translate(10 44) rotate(24)" />
        </g>
        <g transform="translate(77 -85)">
          <use href="#rim" />
          <circle r="89" cy="-5" fill="#a62a0b" />
          <circle r="84" cy="-6" fill="#eb5515" />
          {scatter(100, 78, ['#b53109', '#ff9628'], 5, 3)}
          <path
            d="M-64 -22C4 -105 115 -8 24 42S-61 -12 -16 -21S52 14 8 9"
            fill="none"
            stroke="#ffe6ac"
            strokeWidth="5"
          />
          {[
            [0, -55, 30],
            [49, -25, 60],
            [-45, -26, -12],
            [1, -5, 12],
            [-42, 30, 40],
            [17, 49, 73],
            [54, 18, 11],
          ].map(([x, y, a]) => (
            <g key={x} transform={`translate(${x} ${y}) rotate(${a})`}>
              <rect
                x="-16"
                y="-13"
                width="34"
                height="36"
                rx="5"
                fill="#aa360c"
              />
              <rect
                x="-16"
                y="-16"
                width="32"
                height="30"
                rx="4"
                fill="#ffca60"
                stroke="#7e2b0d"
                strokeWidth="2"
              />
              <path
                d="M-13 10V-13H12"
                fill="none"
                stroke="#ffedac"
                strokeWidth="4"
              />
            </g>
          ))}
          {scatter(35, 75, ['#165c28', '#589136'], 5, 3)}
        </g>
        <g transform="translate(-23 93)">
          <circle r="99" fill="#d6a75d" />
          <circle r="95" fill="#fffbdf" />
          {scatter(380, 90, ['#eed59a', '#fff', '#f5e8c1', '#ffb932'], 7, 2)}
          <use href="#leaf" />
          <use href="#leaf" transform="rotate(120)" />
          <use href="#leaf" transform="rotate(240)" />
        </g>
        <g transform="translate(-145 75) scale(.55)">
          <use href="#rim" />
          <circle r="88" cy="-5" fill="#458035" />
          {scatter(85, 80, ['#215429', '#92b942'], 6, 3)}
        </g>
        <g transform="translate(123 80)">
          {[-20, 1, 22].map((x) => (
            <g key={x} transform={`translate(${x} ${x * 0.7})`}>
              {[31, 22, 13].map((r) => (
                <circle
                  key={r}
                  r={r}
                  fill="#fff0ef"
                  stroke="#ae4161"
                  strokeWidth="4"
                />
              ))}
            </g>
          ))}
        </g>
        <g transform="translate(76 147) rotate(31)">
          <path
            d="M-44 0A44 44 0 0 0 44 0Z"
            fill="#ffeb79"
            stroke="#658f27"
            strokeWidth="6"
          />
          <path
            d="M-39 2H39M-28 30L0 2V41M0 2L28 30"
            stroke="#fffad2"
            strokeWidth="4"
            fill="none"
          />
        </g>
        <g transform="translate(-69 43) rotate(25)">
          <path
            d="M0 0Q37 -4 85 14Q30 13 0 25Q-30 19 0 0Z"
            fill="#d52c0c"
            stroke="#721b09"
            strokeWidth="3"
          />
          <path
            d="M-29 2Q-16 0 -7 12"
            fill="none"
            stroke="#27592d"
            strokeWidth="7"
          />
        </g>
        <use href="#leaf" transform="translate(-237 -115) rotate(35)" />
        <use href="#leaf" transform="translate(241 111) rotate(190)" />
      </g>
    </svg>
  );
}
