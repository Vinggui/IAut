"""A complete IAut driver for one pretend fan."""
import asyncio
import os

import grpc
from iaut.driver.v1 import driver_pb2 as pb, driver_pb2_grpc


class Fan(driver_pb2_grpc.DriverServicer):
    def __init__(self):
        self.events = asyncio.Queue()
        self.stopped = asyncio.Event()

    async def Init(self, request, context):
        return pb.InitResponse(ok=True, manifest=pb.Manifest(name="Fan", version="0.1.0", api_version="v1"))

    async def Health(self, request, context):
        return pb.HealthResponse(status=pb.HealthResponse.STATUS_READY)

    # What the device can do. IAut makes the card, the permissions and the automation blocks from this.
    async def Discover(self, request, context):
        power = pb.IO(id="power", name="Power", type=pb.IO.TYPE_TOGGLE, value="off",
                      ai_security_level=pb.IO.AI_SECURITY_LEVEL_LOW)
        return pb.DiscoverResponse(devices=[
            pb.Device(id="fan-1", name="Fan", domain="fan", inputs=[power], outputs=[power])])

    async def Command(self, request, context):
        if (request.device_id, request.io_id) != ("fan-1", "power"):
            return pb.CommandResponse(command_id=request.command_id, status=pb.CommandResponse.STATUS_FAILED, error="unknown device")
        # Talk to the real fan here, then report what it did.
        await self.events.put(pb.Event(kind=pb.Event.KIND_STATE, device_id=request.device_id, io_id=request.io_id, value=request.value))
        return pb.CommandResponse(command_id=request.command_id, status=pb.CommandResponse.STATUS_DONE)

    async def Subscribe(self, request, context):
        while True:
            yield await self.events.get()

    async def Shutdown(self, request, context):
        self.stopped.set()
        return pb.ShutdownResponse(ok=True)


async def main():
    server, fan = grpc.aio.server(), Fan()
    driver_pb2_grpc.add_DriverServicer_to_server(fan, server)
    server.add_insecure_port("unix:" + os.environ["IAUT_DRIVER_SOCKET"])
    await server.start()
    await fan.stopped.wait()
    await server.stop(3)


asyncio.run(main())
