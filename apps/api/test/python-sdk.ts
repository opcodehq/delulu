import { type Get, runConsumer } from "./installed-sdk";

export async function verifyPythonAccess(
  get: Get,
  workspaceId: string,
  token: string
) {
  const installed = process.env.DELULU_TEST_PYTHON_SDK;
  if (!installed) {
    throw new Error("Missing Python test installation");
  }
  return runConsumer({
    get,
    workspaceId,
    token,
    installed,
    command: "python3",
    args: [
      "-I",
      "-c",
      `
import os, sys
sys.path.insert(0, os.environ["SDK"])
from delulu_sdk import Client, ApiError
client = Client(os.environ["ORIGIN"], token=os.environ["KEY"])
workspace = os.environ["WORKSPACE"]
page = client.connections_list(workspace_id=workspace, limit="1")
assert page["data"] == []
sites = client.channel_destinations_list(workspace_id=workspace)
assert sites["destinations"] == [] and sites["connections"] == []
for read in [client.posts_list, client.channel_messages_list]:
    try:
        read(workspace_id=workspace)
    except ApiError as error:
        assert error.status == 403, error.status
    else:
        raise AssertionError(f"The accounts-only key could use {read.__name__}")
print("verified")
`,
    ],
  });
}
