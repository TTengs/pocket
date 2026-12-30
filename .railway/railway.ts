import { defineRailway, github, preserve, project, service } from "railway/iac";
// This repository manages only its own resources in the environment. Other
// repositories export their own partial name.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "pocket";
export default defineRailway(() => {
  const pocket = service("pocket", {
    source: github("TTengs/pocket", { branch: "main", checkSuites: false }),
    build: { buildEnvironment: "V3", builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
    healthcheck: "/api/health",
    healthcheckTimeout: 60,
    replicas: { "ams": 1 },
    env: { POCKET_PASSWORD: preserve() },
  });

  return project("Pocket", {
    variables: { managed: true },
    resources: [pocket],
  });
});
