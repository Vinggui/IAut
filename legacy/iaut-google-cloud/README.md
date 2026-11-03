# IAut Google Cloud project

This repository includes the tools to remotely develop IAut using the Google Cloud platform.

## Useful commands

* To start the firestore emulator only and using a seed of data:

    `firebase emulators:start --only firestore --import seed`

* To export the seed:

    `firebase emulators:export seed`


## Docker
* To start the firestore emulator only and using a seed of data:

    `docker-compose up`

* To login

    `docker-compose exec firestore firebase login`

* To export the seed:

    `docker-compose exec firestore firebase emulators:export seed`
