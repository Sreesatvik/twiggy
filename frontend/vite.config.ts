import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  plugins: [
    react(),
    {
      name: 'public-menu',
      resolveId(id) {
        if (id === 'virtual:restaurants') return '\0restaurants';
        if (id === 'virtual:public-menu') return '\0public-menu';
      },
      load(id) {
        if (id !== '\0restaurants' && id !== '\0public-menu') return;
        const catalogue = (file: string, fields: string[]) => {
          const path = fileURLToPath(
            new URL('../data/' + file + '.json', import.meta.url),
          );
          this.addWatchFile(path);
          const rows: Record<string, unknown>[] = JSON.parse(
            readFileSync(path, 'utf8'),
          );
          return rows.map((row) =>
            Object.fromEntries(fields.map((key) => [key, row[key]])),
          );
        };
        const restaurants = catalogue('restaurants', [
          'id',
          'name',
          'city',
          'cuisine',
          'lat',
          'lng',
          'rating',
        ]);
        if (id === '\0restaurants') {
          return 'export const restaurants=' + JSON.stringify(restaurants);
        }
        const dishes = catalogue('dishes', [
          'id',
          'restaurant_id',
          'name',
          'veg_type',
          'jain_friendly',
          'allergens',
          'price',
          'prep_minutes',
        ]);
        return (
          "export { restaurants } from 'virtual:restaurants';export const dishes=" +
          JSON.stringify(dishes)
        );
      },
    },
  ],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/mcp': 'http://localhost:3000',
    },
  },
  build: { outDir: '../dist/web', emptyOutDir: true },
});
