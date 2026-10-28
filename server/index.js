import { createApp } from './app.js';

const port = +process.env.PORT || 3000;
const { server } = createApp(process.env.DB_PATH ? { dbPath: process.env.DB_PATH } : {});
server.listen(port, () => console.log(`Business Management Software → http://localhost:${port}`));
