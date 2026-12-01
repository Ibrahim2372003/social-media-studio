import { createApp } from './app.js';
import { getConfig } from './config.js';

const config = getConfig();
const app = createApp(config);

app.listen(config.port, () => {
  console.log(`Mock platform listening on http://localhost:${config.port}`);
});
