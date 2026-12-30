"""The only way in and out of the Claude Code container.

In: requests from IAUT, which shares a network with this gate but not with Claude Code. Out: HTTPS to the hosts
Claude Code needs, so neither it nor anything it runs can reach the home network, the host or
other sites.
"""
import asyncio
import os

BRIDGE = os.environ.get("BRIDGE_HOST", "claude-agent")
HOSTS = set(os.environ.get("ALLOWED_HOSTS", "api.anthropic.com,platform.claude.com,claude.ai,claude.com").split(","))


async def copy(reader, writer):
    try:
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    except OSError:
        pass
    finally:
        writer.close()


async def join(reader, writer, host, port):
    try:
        far_reader, far_writer = await asyncio.wait_for(asyncio.open_connection(host, port), 20)
    except (OSError, asyncio.TimeoutError):
        return False
    return asyncio.gather(copy(reader, far_writer), copy(far_reader, writer))


async def inward(reader, writer):
    if not await join(reader, writer, BRIDGE, 8080):
        writer.close()


async def outward(reader, writer):
    try:
        head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 20)
        method, target, _ = head.split(b"\r\n", 1)[0].decode("ascii").split(" ")
        host, _, port = target.rpartition(":")
    except (OSError, ValueError, asyncio.TimeoutError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
        writer.close()
        return
    if method != "CONNECT" or host.lower() not in HOSTS or port != "443":
        print("refused", method, target[:200])
        writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
        writer.close()
        return
    writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
    if not await join(reader, writer, host, 443):
        writer.close()


async def main():
    await asyncio.start_server(inward, "0.0.0.0", 8090)
    await asyncio.start_server(outward, "0.0.0.0", 3128)
    await asyncio.Event().wait()


if __name__ == "__main__":
    asyncio.run(main())
