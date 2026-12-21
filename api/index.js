// Vercel serverless entry — delegates to the same http server used locally.
const server = require('../server.js');
module.exports = (req, res) => server.emit('request', req, res);
