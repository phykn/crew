// Loaded before the app under test: a start that fails says so and ends, where Electron would put an error window on the user's screen
const { app, dialog } = require('electron');
const path = require('node:path');

const fail = (...why) => {
  console.error(...why);
  app.exit(1);
};
process.on('uncaughtException', fail);
dialog.showErrorBox = fail;

// A test of the start as a package makes it, where the login shell is asked for the user's environment first
if (process.env.CREW_AS_PACKAGED === '1') {
  Object.defineProperty(app, 'isPackaged', { value: true });
  Object.defineProperty(process, 'resourcesPath', { value: path.join(__dirname, '..') });
}
