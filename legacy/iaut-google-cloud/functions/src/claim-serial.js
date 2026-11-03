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
    let loginToken = request.body.loginToken
    if (loginToken === undefined) {
        //Bad request
        response.status(400).send('Request without login token');
        return;
    }

    let userDoc = await db.collection(md.usersCol).doc(request.user.uid).get();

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
        let serialDoc = await db.collection(md.serialsCol).doc(loginToken).get();

        if (!serialDoc.exists) {
            console.log('Serial number does not exist!');
            //Bad request
            response.status(400).send('Serial number does not exist!');
            return
        }
        //Continue if serialDoc exists...

        
        //Update user, remove one serial token
        userObj.serialKeyAvailable--;
        userDoc.ref.update(userObj);

        //Create a new environment for this new device, using the same serial number
        let envObj = md.createEnvironDocObj(userDoc.ref);
        envObj.name = "Deu!!!";
        let newEnv = db.collection(md.environCol).doc(serialDoc.id);
        newEnv.set(envObj);
        
        //update serial doc, make it claimed
        let serialObj = md.parseSerialDocObj(serialDoc);
        serialObj.claimed = true;
        serialDoc.ref.update(serialObj);
        
        response.status(200).send();
    } else {
        // Payment Required
        console.log('Client does not have enought serials available.');
        response.status(402).send('Not enought serials available.');
    }
    return;
});

// This HTTPS endpoint can only be accessed by your Firebase Users.
// Requests need to be authorized by providing an `Authorization` HTTP header
// with value `Bearer <Firebase ID Token>`.
module.exports = app;