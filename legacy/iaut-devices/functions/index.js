const functions = require('firebase-functions');
const admin = require('firebase-admin');

var serviceAccount = require("C:/iuat-projects/iaut-devices/google-app-credentials.json");

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: "https://iaut-devices.firebaseio.com"
});

var bucket = admin.storage().bucket();

// // Create and Deploy Your First Cloud Functions
// // https://firebase.google.com/docs/functions/write-firebase-functions
//
exports.bootup = functions.https.onRequest((request, response) => {
 response.send("Hello from IAut!");
});

exports.getupdate = functions.https.onRequest((request, response) => {
 response.send("1.0.1 https://firebasestorage.googleapis.com/v0/b/iaut-devices.appspot.com/o/main.ino.d1_mini.bin?alt=media&token=535d9d9b-0f03-4770-bf27-9a98a85f279f");
});

exports.getparams = functions.https.onRequest((request, response) => {
 response.send("1;28800000;2");
});

exports.pumpon = functions.https.onRequest((request, response) => {
 response.send("Hello from Firebase!");
});

exports.pumpoff = functions.https.onRequest((request, response) => {
 response.send("Hello from Firebase!");
});



// const json2csv = require("json2csv").parse;
exports.csvJsonReport = functions.https.onRequest((request, response) => {
  const options = {
        prefix: 'main.ino',
    };


  bucket
        .getFiles(options)
        .then(results => {
            const files = results[0];

            // console.log('Files:');
            // files.forEach(file => {
            //     console.log(file.name);
            // });
            response.send(files);
        })
        .catch(err => {
            console.error('ERROR:', err);
            response.status(400).send(err);
        });
});