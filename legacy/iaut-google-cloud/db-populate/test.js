const assert = require('assert');
// const test = require('@firebase/rules-unit-testing')({
//     databaseURL: 'https://my-project.firebaseio.com',
//     storageBucket: 'my-project.appspot.com',
//     projectId: 'my-project',
//   }, 'path/to/serviceAccountKey.json');
const firebase = require('@firebase/rules-unit-testing');
const { env } = require('process');

const MY_PROJECT_ID = "iaut-ae0c6"

const myId = "hWOdqQgXGYPPF6yTyUis54Pm60Q2";
const anotherId = "XSrVqZi8EaUiI6l1fzw5lCpZOrj1";

const envId = "447UYG3yXpzLVh3AGVyP";
const driverId = "PMbNixmFx87HsVHS6iAz";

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


    // it("Create new device", async () => {
    //     const db = getFS(myAuth);
    //     const devCol = db.collection('environments').doc(envId).collection('devices');
    //     await firebase.assertSucceeds(
    //         devCol.add({
    //             name: "Reporter",
    //             driverID: driverId,
    //             presentation: "",
    //             code: "report",
    //             icon: "home",
    //             writers: [myId, anotherId],
    //             reader: [],
    //             cardStyle: {
    //                 'color': "",
    //                 'border-radius': "",
    //                 'backgroud': "",
    //             },
    //             headerStyle: {
    //                 'color': "black",
    //                 'border-radius': "",
    //                 'backgroud': "gray",
    //             },
    //             iconStyle: {
    //                 'color': "",
    //             },
    //             inputs: [],
    //             outputs: [
    //                 {
    //                     name: "Receiver",
    //                     code: "output",
    //                     type: 0,
    //                     presentation: "",
    //                     processing: false,
    //                     value: "received!",
    //                 },
    //                 {
    //                     name: "Temperature",
    //                     code: "output",
    //                     type: 2,
    //                     presentation: "",
    //                     processing: false,
    //                     value: "73",
    //                     step: 1,
    //                     unitSI: "fahrenheit",
    //                 },],
    //         })
    //     );
    // })

    // it("Create new input in device", async () => {
    //     const devId = "B93LDSQHyvFbFs7pnKCj";
    //     const db = getFS(myAuth);
    //     const devCol = db.collection('environments').doc(envId).collection('devices').doc(devId);
    //     await firebase.assertSucceeds(
    //         devCol.update({
    //             inputs: [
    //                 {
    //                     name: "Intensity",
    //                     code: "sensor",
    //                     type: 1,//2
    //                     presentation: "",
    //                     processing: false,
    //                     step: 0,
    //                     unitSI: "celsius",
    //                     value: "42",
    //                     ranges: "[5:10]"
    //                 },
    //                 {
    //                     name: "Color",
    //                     code: "sensor",
    //                     type: 5,
    //                     presentation: "",
    //                     processing: false,
    //                     value: "#ffff00",
    //                 },
    //                 {
    //                     name: "Message",
    //                     code: "sensor",
    //                     type: 0,
    //                     presentation: "",
    //                     processing: false,
    //                     value: "New big text",
    //                     ranges: "5:10"
    //                 },
    //             ],
    //         })
    //     );
    // })

    // it("Create new output in device", async () => {
    //     const devId = "vdPWZ2dLNHKy5mQEDAdj";
    //     const db = getFS(myAuth);
    //     const devCol = db.collection('environments').doc(envId).collection('devices').doc(devId);
    //     await firebase.assertSucceeds(
    //         devCol.update({
    //             outputs: [
    //                 {
    //                     name: "Receiver",
    //                     code: "output",
    //                     type: 0,
    //                     presentation: "",
    //                     processing: false,
    //                     value: "received!",
    //                 },
    //                 {
    //                     name: "Room temperature",
    //                     code: "sensor",
    //                     type: 2,
    //                     presentation: "",
    //                     unitSI: "celsius",
    //                     value: "70",
    //                 },
    //             ],
    //         })
    //     );
    // })

    it("Create new output report in device", async () => {
        const devId = "vdPWZ2dLNHKy5mQEDAdj";
        const db = getFS(myAuth);
        const devCol = db.collection('environments').doc(envId).collection('devices').doc(devId).collection('outputs');
        await firebase.assertSucceeds(
            devCol.add({
                name: "Receiver",
                code: "output",
                deviceCode: "report",
                driverId: "PMbNixmFx87HsVHS6iAz",
                registry: {
                    createdAt: firebase.firestore.Timestamp.now(),
                    createdBy: "Vini",
                    updatedAt: firebase.firestore.Timestamp.now(),
                    updatedBy: "Vini",

                },
                value: "received 3",
            })
        );
    })
})

// beforeEach(async() => {

// })

// after(async() => {

// })