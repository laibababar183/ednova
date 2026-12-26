// M-08 (UI-06 "quiz scores"): 0-100% ki ek series ka line chart, inline SVG, sirf design tokens ke rang.
// 2px line, 8px dots (surface ring ke saath), har dot par tooltip, aur chhupi hui data table.

const WIDTH = 460; // card ki asal chaurai ke qareeb, takay axis text chhota na ho
const HEIGHT = 180;
const PAD = { top: 12, right: 12, bottom: 24, left: 40 };

/**
 * Percent trend. points: [{ key, label, value (0-100), title }] waqt ki tarteeb mein.
 * ariaLabel chart ka khulasa; columns table ke headings.
 */
export default function TrendLine({ points, ariaLabel, columns }) {
  const plotW = WIDTH - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i) =>
    points.length === 1
      ? PAD.left + plotW / 2
      : PAD.left + (plotW * i) / (points.length - 1);
  const y = (value) => PAD.top + plotH - (value / 100) * plotH;
  const line = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(i)},${y(p.value)}`)
    .join(" ");
  const labelIndexes = new Set([0, points.length - 1]);

  return (
    <figure className="stack chart-figure">
      <svg
        className="chart"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={ariaLabel}
      >
        {[0, 50, 100].map((tick) => (
          <g key={tick}>
            <line
              className="chart-grid"
              x1={PAD.left}
              x2={WIDTH - PAD.right}
              y1={y(tick)}
              y2={y(tick)}
            />
            <text
              className="chart-axis"
              x={PAD.left - 6}
              y={y(tick) + 4}
              textAnchor="end"
            >
              {tick}%
            </text>
          </g>
        ))}
        {points.length > 1 && <path className="chart-line" d={line} />}
        {points.map((point, i) => (
          <g key={point.key} data-testid="chart-dot">
            <title>{point.title}</title>
            <circle cx={x(i)} cy={y(point.value)} r={12} fill="transparent" />
            <circle className="chart-dot" cx={x(i)} cy={y(point.value)} r={5} />
            {labelIndexes.has(i) && (
              <text
                className="chart-axis"
                x={x(i)}
                y={HEIGHT - 6}
                textAnchor={
                  points.length === 1 ? "middle" : i === 0 ? "start" : "end"
                }
              >
                {point.label}
              </text>
            )}
          </g>
        ))}
      </svg>
      <table className="visually-hidden">
        <caption>{ariaLabel}</caption>
        <thead>
          <tr>
            <th scope="col">{columns[0]}</th>
            <th scope="col">{columns[1]}</th>
          </tr>
        </thead>
        <tbody>
          {points.map((point) => (
            <tr key={point.key}>
              <td>{point.title}</td>
              <td>{point.value}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
