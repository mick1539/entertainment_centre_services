FROM node:22-alpine
WORKDIR /sim
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
USER node
CMD ["node", "sim.js"]
