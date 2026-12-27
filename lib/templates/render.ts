/** Variables usable in subjects and bodies. Syntax: {{name}} or with a fallback {{name|there}}. */
export const TEMPLATE_VARIABLES = ["name", "firstName", "company", "category", "industry", "contentType", "website", "socialUrl", "email"] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

export type TemplateLead = {
  email?: string | null; name?: string | null; company?: string | null; website?: string | null; contentType?: string | null;
  industry?: string | null; socialUrl?: string | null; category?: string | null;
};
export type VariableValues = Partial<Record<TemplateVariable, string>>;

const PLACEHOLDER = /\{\{\s*([A-Za-z]+)\s*(?:\|([^{}]*))?\}\}/g;
const clean = (v?: string | null) => (v ?? "").replace(/\s+/g, " ").trim();

export function leadVariables(lead: TemplateLead): VariableValues {
  const name = clean(lead.name);
  return {
    name, firstName: name.split(" ")[0] ?? "", company: clean(lead.company), category: clean(lead.category), industry: clean(lead.industry),
    contentType: clean(lead.contentType), website: clean(lead.website), socialUrl: clean(lead.socialUrl), email: clean(lead.email),
  };
}

export const SAMPLE_LEAD: TemplateLead = {
  name: "Alex Morgan", company: "Northwind Studio", category: "Technology", industry: "Software", contentType: "Technology",
  website: "https://northwind.example", socialUrl: "https://example.com/northwind", email: "alex@northwind.example",
};

/**
 * Replaces placeholders. A variable with no value and no fallback renders as an empty string and is reported in `missing`,
 * so callers can warn instead of sending "Hi ,".
 */
export function renderTemplate(text: string, values: VariableValues): { text: string; missing: string[] } {
  const missing = new Set<string>();
  const out = text.replace(PLACEHOLDER, (_m, rawName: string, fallback?: string) => {
    const key = (TEMPLATE_VARIABLES as readonly string[]).find((v) => v.toLowerCase() === rawName.toLowerCase());
    const value = key ? (values[key as TemplateVariable] ?? "") : "";
    if (value) return value;
    if (fallback !== undefined && fallback.trim() !== "") return fallback.trim();
    missing.add(key ?? rawName);
    return "";
  });
  return { text: out, missing: [...missing] };
}

export type TemplateInput = { name: string; category: string; subject: string; body: string; tone?: string | null; aiInstructions?: string | null; personalizationRules?: string | null };

/** Errors block saving. Warnings are shown but do not block. */
export function validateTemplate(t: TemplateInput): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const need = (label: string, v: string, min: number, max: number) => {
    if (v.trim().length < min) errors.push(`${label} is required.`);
    else if (v.length > max) errors.push(`${label} is longer than ${max} characters.`);
  };
  need("Name", t.name, 1, 100);
  need("Category", t.category, 1, 60);
  need("Subject", t.subject, 1, 200);
  need("Body", t.body, 10, 5000);
  if (/[\r\n]/.test(t.subject)) errors.push("Subject must be a single line.");
  if ((t.tone ?? "").length > 40) errors.push("Tone is longer than 40 characters.");
  if ((t.aiInstructions ?? "").length > 2000) errors.push("AI instructions are longer than 2000 characters.");
  if ((t.personalizationRules ?? "").length > 2000) errors.push("Personalization rules are longer than 2000 characters.");

  for (const [label, text] of [["Subject", t.subject], ["Body", t.body]] as const) {
    const opens = (text.match(/\{\{/g) ?? []).length;
    const closes = (text.match(/\}\}/g) ?? []).length;
    const valid = [...text.matchAll(PLACEHOLDER)];
    if (opens !== closes || valid.length !== opens) errors.push(`${label} has a malformed placeholder. Use {{name}} or {{name|fallback}}.`);
    for (const m of valid) {
      if (!(TEMPLATE_VARIABLES as readonly string[]).some((v) => v.toLowerCase() === m[1]!.toLowerCase())) {
        errors.push(`${label} uses unknown variable "${m[1]}". Allowed: ${TEMPLATE_VARIABLES.join(", ")}.`);
      }
    }
  }
  if (errors.length === 0) {
    if (!/\{\{\s*(name|firstName)\b/i.test(t.body)) warnings.push("The body does not address the recipient by name.");
    const subj = [...t.subject.matchAll(PLACEHOLDER)].filter((m) => !m[2]?.trim());
    if (subj.length) warnings.push("The subject uses variables without a fallback. It may render incomplete when data is missing.");
  }
  return { errors, warnings };
}
