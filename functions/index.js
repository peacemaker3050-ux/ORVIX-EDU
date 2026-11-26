const { onRequest } = require("firebase-functions/v2/https");

exports.helloWorld = onRequest((req, res) => {
  res.json({ ok: true, message: "Hello from ORVIX EDU Cloud Functions!" });
});
