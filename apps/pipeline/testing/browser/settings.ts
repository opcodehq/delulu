export const appPort = Number(process.env.PIPELINE_BROWSER_PORT ?? 4190);
export const deluluPort = appPort + 1;
export const appOrigin = `http://127.0.0.1:${appPort}`;
export const deluluOrigin = `http://127.0.0.1:${deluluPort}`;
