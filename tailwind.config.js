/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    // `wide` is where the hero moves beside the lists; lib/useWide reads the same width.
    screens: { sm: '640px', wide: '1000px' },
    // src/styles/globals.css owns the values.
    colors: {
      text: 'var(--text)',
      muted: 'var(--muted)',
      'muted-2': 'var(--muted-2)',
      faint: 'var(--faint)',
      blue: 'var(--blue)',
      green: 'var(--green)',
      orange: 'var(--orange)',
      red: 'var(--red)',
      well: 'var(--well)',
    },
  },
  plugins: [],
};
