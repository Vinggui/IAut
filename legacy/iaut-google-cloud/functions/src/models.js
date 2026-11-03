const md = {
    usersCol: 'users',
    
    serialsCol: 'serials',
    serialDoc: {
        owner: 'owner',
        claimed: 'claimed',
        serial: 'serial'
    },

    environCol: 'environments',
    environDoc: {
        name: 'name',
        owner:  'owner'
    },

    parseUserDocObj: function (userObjDoc) {
        const {serialKeyAvailable} = userObjDoc.data();
        
        newObj = {};
        newObj.serialKeyAvailable = serialKeyAvailable;
        return newObj;
    },

    createSerialDocObj: function (owner, serial) {
        newObj = {};
        newObj.owner = owner;
        newObj.serial = serial;
        newObj.claimed = false;
        return newObj;
    },
    parseSerialDocObj: function (serialObjDoc) {
        const {
            owner,
            serial,
            claimed,
        } = serialObjDoc.data();

        newObj = {};
        newObj.owner = owner;
        newObj.serial = serial;
        newObj.claimed = claimed;
        return newObj;
    },

    createEnvironDocObj: function (owner) {
        newObj = {};
        newObj.owner = owner;
        newObj.name = "";
        return newObj;
    }
};

module.exports = {
    md,
};