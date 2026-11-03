const assert = require('assert');
// const test = require('@firebase/rules-unit-testing')({
//     databaseURL: 'https://my-project.firebaseio.com',
//     storageBucket: 'my-project.appspot.com',
//     projectId: 'my-project',
//   }, 'path/to/serviceAccountKey.json');
const firebase = require('@firebase/rules-unit-testing');

const MY_PROJECT_ID = "iaut-ae0c6"

const myId = "wEjksKjL0RQ8Qbrp1jfUDw61pEi1";
const anotherId = "XSrVqZi8EaUiI6l1fzw5lCpZOrj1";

const myAuth = { uid: myId, email: "viniciusgguima@gmail.com" };
const anotherAuth = { uid: anotherId, email: "aba@gmail.com" };

function getFS(auth) {
    return firebase.initializeTestApp({
        projectId: MY_PROJECT_ID,
        auth: auth,
    }).firestore();
}

function getAdminFS() {
    return firebase.initializeAdminApp({
        projectId: MY_PROJECT_ID,
    }).firestore();
}

describe("IAut firestore app", () => {
    it("Read access to users themselves", async () => {
        const db = getFS(myAuth);
        const testDoc = db.collection('users').doc(myId)
        await firebase.assertSucceeds(testDoc.get());
    })
    it("Deny read access to users from another user", async () => {
        const db = getFS(anotherAuth);
        const testDoc = db.collection('users').doc(myId)
        await firebase.assertFails(testDoc.get());
    })
})

// beforeEach(async() => {

// })

// after(async() => {

// })