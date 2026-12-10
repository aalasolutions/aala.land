import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { extensions, classicEmberSupport, ember } from '@embroider/vite';
import { babel } from '@rollup/plugin-babel';

export default defineConfig({
  // Declared so an in-process dev server restart does not append the Embroider optimizer plugins twice.
  optimizeDeps: {},
  plugins: [
    classicEmberSupport(),
    ember(),
    babel({
      babelHelpers: 'runtime',
      extensions,
    }),
  ],
  resolve: {
    alias: [
      {
        // @wovenui/core's exports map hides the src/ partials app/styles/_wovenui.scss forwards
        find: /^@wovenui\/core\/src\//,
        replacement: fileURLToPath(
          new URL('./node_modules/@wovenui/core/src/', import.meta.url),
        ),
      },
    ],
  },
});
