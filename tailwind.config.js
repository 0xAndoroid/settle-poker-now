/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '-apple-system',
          'BlinkMacSystemFont',
          '"SF Pro Text"',
          'Inter',
          'ui-sans-serif',
          'system-ui',
          '"Segoe UI"',
          'sans-serif',
        ],
        mono: ['ui-monospace', 'SFMono-Regular', '"SF Mono"', 'Menlo', 'Consolas', 'monospace'],
      },
      colors: {
        // Andromeda Slate palette (dark & light); see globals.css for the
        // source triples and alpha line tokens. Fixed-alpha entries
        // intentionally do not compose with slash-opacity modifiers.
        bg: 'rgb(var(--bg) / <alpha-value>)',
        surface: 'rgb(var(--surface) / <alpha-value>)',
        'surface-2': 'rgb(var(--surface-2) / <alpha-value>)',
        'surface-3': 'rgb(var(--surface-3) / <alpha-value>)',
        'surface-soft': 'rgb(var(--surface-soft) / <alpha-value>)',
        'seg-thumb': 'var(--seg-thumb)',
        backdrop: 'var(--backdrop)',
        'fill-1': 'rgb(var(--line-rgb) / 0.04)',
        'fill-2': 'rgb(var(--line-rgb) / 0.08)',
        edge: 'var(--edge)',
        line: 'var(--row-line)',
        'line-strong': 'var(--hairline)',
        fg: 'rgb(var(--fg) / <alpha-value>)',
        'fg-dim': 'rgb(var(--fg-dim) / <alpha-value>)',
        'fg-mute': 'rgb(var(--fg-mute) / <alpha-value>)',
        faint: 'rgb(var(--faint) / <alpha-value>)',
        primary: 'rgb(var(--primary) / <alpha-value>)',
        'on-primary': 'rgb(var(--on-primary) / <alpha-value>)',
        'accent-fill': 'rgb(var(--accent) / <alpha-value>)',
        'on-accent': 'rgb(var(--on-accent) / <alpha-value>)',
        accent: 'rgb(var(--blue) / <alpha-value>)',
        gain: 'rgb(var(--green) / <alpha-value>)',
        loss: 'rgb(var(--red) / <alpha-value>)',
        warn: 'rgb(var(--yellow) / <alpha-value>)',
        live: 'rgb(var(--purple) / <alpha-value>)',
        forced: 'rgb(var(--orange) / <alpha-value>)',
        'warn-mark': 'rgb(var(--yellow-mark) / <alpha-value>)',
        'loss-mark': 'rgb(var(--red-mark) / <alpha-value>)',
      },
      letterSpacing: {
        ticker: '0.12em',
        'tight-2': '-0.02em',
        'tight-3': '-0.03em',
      },
      fontSize: {
        '2xs': ['10px', { lineHeight: '14px' }],
        tick: ['11px', { lineHeight: '14px', letterSpacing: '0.12em' }],
      },
      keyframes: {
        live: {
          '0%, 60%, 100%': { transform: 'scale(1)', opacity: '1' },
          '30%': { transform: 'scale(1.6)', opacity: '0.5' },
        },
      },
    },
  },
  plugins: [],
};
