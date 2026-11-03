const functions = require('firebase-functions');

//Local functions
const registerNewSerial = require('./src/new-serial');
const claimSerial = require('./src/claim-serial');


// exports.requestNewSerial = functions.https.onRequest(app);
module.exports = {
  'registerNewSerial': functions.https.onRequest(registerNewSerial),
  'claimSerial': functions.https.onRequest(claimSerial),
};