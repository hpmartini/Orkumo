import path from 'path';

/** Tailwind (v3) theme of the host, for its own CSS (vite.config.ts) and for module UIs (moduleStyles.js) */
export const tailwindConfig = {
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
      colors: {
        // Blue-tinted scale derived from the Ghostty theme (#304370). Text steps
        // 100-500 keep >= 4.5:1 on 900/850; 600 is text-safe on 900 only, prefer 500 for text.
        gray: {
          50: '#f6f8fd',
          100: '#eaeff9',
          200: '#d6dff1',
          300: '#c4d0ea',
          400: '#b8c7e6',
          500: '#adbde0',
          600: '#94a8d6',
          700: '#4f67a0',
          750: '#3b5081',
          800: '#344a7b',
          850: '#2c4070',
          900: '#243562',
          950: '#1a274b',
        },
        // Ghostty selection (#4b72a8) darkened so white text keeps 6:1, and its cursor.
        // sel = selected row while the rail has focus, cursor = outline while it does not
        sel: '#3f6399',
        cursor: '#8fd0ff',
      },
    },
  },
};

/** Files with the host's class names below `root`: the sources */
export const hostSources = (root) =>
  [
    '{App,index}.tsx',
    '{constants,types}.ts',
    '{components,hooks,services,utils}/**/*.{ts,tsx}',
    'node_modules/@hpmartini/agents-ui/dist/**/*.js',
  ].map((glob) => path.join(root, glob));

/** The built client: all there is of the host in the packaged app and in Docker */
export const hostBuild = (root) => [path.join(root, 'dist/assets/*.js')];
