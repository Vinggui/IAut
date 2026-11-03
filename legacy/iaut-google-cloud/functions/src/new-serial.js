const {
    db,
    validateFirebaseIdToken,
} = require('./admin');
const {
  md,
} = require('./models');

const express = require('express');
const cookieParser = require('cookie-parser')();
const cors = require('cors')({origin: true});


//User center unit uses this function to exchange serial number with a owner`s account
const app = express();
app.use(cors);
app.use(cookieParser);
app.use(validateFirebaseIdToken);
app.post('/', async (request, response) => {
  //Verify if this user can have more serials keys
  //Get the user doc and verify the serial available
  let deviceSerial = request.body.serial
  if (deviceSerial === undefined) {
    response.status(400).send('Request without serial number');
    return;
  }

  let userDoc = await db.collection('users').doc(request.user.uid).get();

  if (!userDoc.exists) {
    console.log("User profile doesn't exist");
    //Network Authentication Required
    response.status(511).end();
    return;
  }
  //Continue if userDoc exists...

  let userObj = md.parseUserDocObj(userDoc);

  //Create the serial number for the client to be validated in the next function
  if (userObj.serialKeyAvailable > 0) {
    //Verify if client already have some pending serials
    let querySnapshot = await db.collection(md.serialsCol)
                      .limit(1)
                      .where(md.serialDoc.owner,  '==', userDoc.ref)
                      .where(md.serialDoc.serial, '==', deviceSerial)
                      .get();
    if (querySnapshot.empty) {
      try {
        let serialObj = md.createSerialDocObj(userDoc.ref,deviceSerial);
        db.collection(md.serialsCol).add(serialObj).then(serialRef => {
            console.log('Added serial with ID: ', serialRef.id);
            // OK
            let answer = {"loginToken": serialRef.id};
            response.status(200).send(JSON.stringify(answer));
            return;
          });
      } catch (error) {
        console.log(error);
        // Internal Server Error
        response.status(500).end();
        return;
      }
    } else {
      //Use the existing serial doc
      querySnapshot.forEach(doc => {
        let serialObj = md.parseSerialDocObj(doc);
        
        if(serialObj.claimed === true) {
          //Bad request
          console.debug('User requested serial already in use');
          response.status(400).send('Device serial already in use!');
          return;
        } else {
          console.debug('Serial retrieved');
          let answer = {"loginToken": doc.id};
          response.status(200).send(JSON.stringify(answer));
          return;
        }
      });
    }
  } else {
    // Payment Required
    console.log('Client does not have enought serials available.');
    response.status(402).send('Not enought serials available.');
    return;
  }
});

// This HTTPS endpoint can only be accessed by your Firebase Users.
// Requests need to be authorized by providing an `Authorization` HTTP header
// with value `Bearer <Firebase ID Token>`.
module.exports = app;