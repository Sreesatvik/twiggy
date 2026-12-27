FROM node:22-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm install --include=optional --no-audit --no-fund

COPY . .
RUN npm run build:web
ENV NODE_ENV=production
EXPOSE 3000
# Free Render services don't support pre-deploy commands. Bootstrap the database
# before serving requests; both commands are safe to rerun after a free-instance wake.
CMD ["sh", "-c", "npm run db:migrate && npm run db:seed && npm run start:api"]
