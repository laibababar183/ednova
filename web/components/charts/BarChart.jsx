// M-08 (UI-06 "study activity charts"): ek series ka bar chart, hath se likha inline SVG (koi chart package nahi).
// Rang sirf design tokens se (.chart-bar = --color-primary), is liye dark/light dono theme khud chalti hain.
// Har bar par tooltip (<title>), aur screen reader ke liye chhupi hui data table (dataviz: table view).

const WIDTH = 460; // card ki asal chaurai ke qareeb, takay axis text chhota na ho
const HEIGHT = 180;
const PAD = { top: 12, right: 8, bottom: 24, left: 32 };
const BAR_RADIUS = 4;

/** Upar se gol (4px) aur neeche baseline par seedha bar ka SVG path. */
export function barPath(x, y, width, height, radius = BAR_RADIUS) {
  if (height <= 0) return "";
  const r = Math.min(radius, width / 2, height);
  const bottom = y + height;
  return [
    `M${x},${bottom}`,
    `V${y + r}`,
    `Q${x},${y} ${x + r},${y}`,
    `H${x + width - r}`,
    `Q${x + width},${y} ${x + width},${y + r}`,
    `V${bottom}`,
    "Z",
  ].join(" ");
}

/** Y axis ki saaf had (kam az kam 1, phir 2/5/10 ke qadmon par). */
export function niceMax(value) {
  if (value <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 5, 10].find((s) => s * power >= value);
  return step * power;
}

/**
 * Bar chart. points: [{ label, value, title }]. title tooltip aur table mein jata hai.
 * ariaLabel chart ka khulasa; columns table ke headings [label column, value column].
 */
export default function BarChart({ points, ariaLabel, columns }) {
  const max = niceMax(Math.max(0, ...points.map((p) => p.value)));
  const plotW = WIDTH - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const slot = points.length ? plotW / points.length : plotW;
  const barW = Math.max(2, Math.min(24, slot - 2)); // bars ke beech kam az kam 2px khali jagah
  const y = (value) => PAD.top + plotH - (value / max) * plotH;
  const ticks = [0, max / 2, max];
  const labelIndexes = new Set([
    0,
    Math.floor((points.length - 1) / 2),
    points.length - 1,
  ]);

  return (
    <figure className="stack chart-figure">
      <svg
        className="chart"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={ariaLabel}
      >
        {ticks.map((tick) => (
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
              {Number.isInteger(tick) ? tick : tick.toFixed(1)}
            </text>
          </g>
        ))}
        {points.map((point, i) => {
          const x = PAD.left + slot * i + (slot - barW) / 2;
          const top = y(point.value);
          return (
            <g key={point.label} data-testid="chart-bar">
              <title>{point.title}</title>
              {/* hover ka hissa bar se bara (poori column) */}
              <rect
                x={PAD.left + slot * i}
                y={PAD.top}
                width={slot}
                height={plotH}
                fill="transparent"
              />
              <path
                className="chart-bar"
                d={barPath(x, top, barW, PAD.top + plotH - top)}
              />
              {labelIndexes.has(i) && (
                <text
                  className="chart-axis"
                  x={x + barW / 2}
                  y={HEIGHT - 6}
                  textAnchor="middle"
                >
                  {point.label}
                </text>
              )}
            </g>
          );
        })}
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
            <tr key={point.label}>
              <td>{point.label}</td>
              <td>{point.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
