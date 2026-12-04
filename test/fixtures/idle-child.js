// Forked by test/rendererSecretChannel.test.js: tells the parent it is up, then idles.
process.send('ready');
setInterval(() => {}, 1000);
