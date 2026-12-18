"""List what the PipeWire streams of one process are linked to (from `pw-dump`).

usage: pw-dump | python3 -I pw_links.py <pid>
Prints one line per link: `<direction> <stream node name> <-> <peer node name>`; nothing when the
process has no linked stream. Used by the real-audio scenarios to prove the app under test is
connected to the rig nodes only (never to the real microphone or speakers).
"""
import json
import sys

pid = sys.argv[1]
objs = json.load(sys.stdin)
nodes = {}
clients = set()
for o in objs:
    props = (o.get("info") or {}).get("props") or {}
    if o.get("type") == "PipeWire:Interface:Node":
        nodes[o["id"]] = props
    elif o.get("type") == "PipeWire:Interface:Client" and str(props.get("application.process.id", "")) == pid:
        clients.add(o["id"])
# The process id is a property of the client; a node names its client in `client.id`.
mine = {
    i
    for i, p in nodes.items()
    if str(p.get("application.process.id", "")) == pid or p.get("client.id") in clients or str(p.get("client.id", "")) in {str(c) for c in clients}
}
for o in objs:
    if o.get("type") != "PipeWire:Interface:Link":
        continue
    info = o.get("info") or {}
    out_n, in_n = info.get("output-node-id"), info.get("input-node-id")
    if out_n in mine:
        print("out %s -> %s" % (nodes[out_n].get("node.name", out_n), nodes.get(in_n, {}).get("node.name", in_n)))
    if in_n in mine:
        print("in %s <- %s" % (nodes[in_n].get("node.name", in_n), nodes.get(out_n, {}).get("node.name", out_n)))
