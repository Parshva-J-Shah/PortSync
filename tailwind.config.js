/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: '#071421',
        graphite: '#101E2B',
        navy2: '#142A3B',
        cyan: '#26D9FF',
        ocean: '#167DAD',
        orange: '#FF9B45',
        amber: '#FFC15C',
        critical: '#FF555F',
        positive: '#48D69A',
        ink: '#F3F7FA',
        muted: '#91A5B5',
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI Variable Display', 'Segoe UI', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'Cascadia Mono', 'Consolas', 'ui-monospace', 'monospace'],
      },
      fontSize: {
        '2xs': ['10px', '14px'],
      },
      boxShadow: {
        hud: '0 24px 60px -32px rgba(0,0,0,0.92), inset 0 1px 0 rgba(255,255,255,0.05)',
        glow: '0 0 0 1px rgba(38,217,255,0.35), 0 0 32px -8px rgba(38,217,255,0.35)',
      },
      keyframes: {
        'pulse-ring': {
          '0%': { transform: 'scale(0.6)', opacity: '0.9' },
          '100%': { transform: 'scale(2.2)', opacity: '0' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        'rise-in': {
          '0%': { opacity: '0', transform: 'translateY(8px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        'pulse-ring': 'pulse-ring 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        shimmer: 'shimmer 2.4s linear infinite',
        'rise-in': 'rise-in 0.4s ease-out both',
      },
    },
  },
  plugins: [],
}
