package db

import "time"

var (
	readOnlyDesign = &DesignDoc{
		LocalDBFields: LocalDBFields{
			LocalID: "_design/access",
			Registry: registry{
				CreatedAt: time.Now(),
				CreatedBy: "System auto generated.",
			},
		},
		Language:  "javascript",
		Validator: readOnlyFunc,
	}

	userCommandsDesign = &DesignDoc{
		LocalDBFields: LocalDBFields{
			LocalID: "_design/access",
			Registry: registry{
				CreatedAt: time.Now(),
				CreatedBy: "System auto generated.",
			},
		},
		Language:  "javascript",
		Validator: userCommandsFunc,
	}
)

const (
	readOnlyFunc = `
	function(newDoc, oldDoc, userCtx, secObj) {
		if(~ userCtx.roles.indexOf('_admin')) {
			// Only admins can add files
		} else {
			throw {'forbidden':'This database is read-only'};
		}
	}`

	userCommandsFunc = `
	function(newDoc, oldDoc, userCtx, secObj) {
		function require(obj, field, typeOfValue, ranges, message) {
			message = message || 'Document must have a ' + field;
			if (!obj[field]) throw({forbidden : message});
			if (ranges && ranges.length > 0) {
				if (~ ranges.indexOf(obj[field])) {
					return;
				} else {
					throw({forbidden: 'Document field ' + field + ' has an invalid value: ' + obj[field]});
				}
			}
			if (typeOfValue !== typeof obj[field]) {
				throw({forbidden: 'Document field ' + field + ' has an invalid type: ' + typeof obj[field]});
			}
		};
	
		if (newDoc._deleted === true) {
			// allow deletes by admins and matching users
			// without checking the other fields
			if (~ userCtx.roles.indexOf('_admin') ) {
				return;
			} else {
				throw({forbidden: 'Only admins may delete docs.'});
			}
		}
	
		if (oldDoc) {
			throw({forbidden: 'Docs can not be modified.'});
		}
	
	
		// Documents have to be signed by their authors
		if (newDoc.identification !== userCtx.name) {
			throw({forbidden: 'You may only update documents with your own ID ' + userCtx.name});
		}
	
		require(newDoc, 'createdAt', 'string');
		require(newDoc, 'createdBy', 'string');
		require(newDoc, 'displayName', 'string');
		require(newDoc, 'commandType', 'string', [
			'device_input',
			'set_user',
			'delete_user'
		]);
	
		// Check timestamp
		var timestamp = Date.parse(newDoc.createdAt);
		if (isNaN(timestamp) == false) {
		  throw({forbidden: 'Field created at is not a timestamp.'});
		}
	
		// Check Author
		if (newDoc.createdby !== userCtx.displayName) {
		  throw({forbidden: 'Field created at is not a timestamp.'});
		}
	
		// Specifc conditions for each commands
		if (newDoc.commandType == 'device_input') {
			require(newDoc, 'deviceInput', 'object');
	
			require(newDoc.deviceInput, 'driverID', 'string');
			require(newDoc.deviceInput, 'deviceAddress', 'string');
			require(newDoc.deviceInput, 'deviceCode', 'number');
			require(newDoc.deviceInput, 'inputCode', 'number');
		}
	}	
	`
)
