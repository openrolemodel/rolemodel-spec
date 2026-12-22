import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import expression from "../schema/expression.schema.json" with { type: "json" };
import rules from "../schema/rules.schema.json" with { type: "json" };
import document from "../schema/rolemodel.schema.json" with { type: "json" };

export const ajv = new Ajv2020({ allErrors: true, verbose: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(expression);
ajv.addSchema(rules);
export const validateSchema = ajv.compile(document);
