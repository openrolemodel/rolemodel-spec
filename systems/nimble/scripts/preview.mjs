import { rolemodel, ruleset } from "../rolemodel.mjs";
const { serve } = await rolemodel("prototype/server.mjs");
const server = await serve(Number(process.env.PORT ?? 4173), ruleset);
console.log("Nimble preview at http://127.0.0.1:" + server.address().port);
