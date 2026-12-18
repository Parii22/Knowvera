import { createApp } from './app.js';

const { app, config } = createApp();

app.listen(config.port, () => {
  console.log(
    `[Knowledge Gap Detector API] listening on http://localhost:${config.port} ` +
      `(db=${config.dbProvider}, auth=${config.authProvider}, ai=${config.aiProvider})`
  );
});
