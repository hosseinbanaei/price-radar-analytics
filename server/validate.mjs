/** Minimal schema validation. A schema is {type, ...rules}; objects list fields. */
export class ValidationError extends Error {
  constructor(details) {
    super('Validation failed');
    this.details = details;
  }
}

export const s = {
  string: (o = {}) => ({ type: 'string', min: 0, max: 500, ...o }),
  number: (o = {}) => ({ type: 'number', ...o }),
  int: (o = {}) => ({ type: 'integer', ...o }),
  bool: (o = {}) => ({ type: 'boolean', ...o }),
  enum: (values, o = {}) => ({ type: 'enum', values, ...o }),
  array: (items, o = {}) => ({ type: 'array', items, max: 100, ...o }),
  object: (fields, o = {}) => ({ type: 'object', fields, ...o }),
};

function check(schema, value, path, errors) {
  if (value === undefined || value === null) {
    if (!schema.optional) errors.push({ path, message: 'is required' });
    return undefined;
  }
  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') return errors.push({ path, message: 'must be a string' }), undefined;
      const v = schema.trim === false ? value : value.trim();
      if (v.length < schema.min || v.length > schema.max) errors.push({ path, message: `length must be ${schema.min}-${schema.max}` });
      if (schema.pattern && !schema.pattern.test(v)) errors.push({ path, message: 'has an invalid format' });
      return v;
    }
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return errors.push({ path, message: 'must be a number' }), undefined;
      if (schema.type === 'integer' && !Number.isInteger(value)) errors.push({ path, message: 'must be an integer' });
      if (schema.min !== undefined && value < schema.min) errors.push({ path, message: `must be >= ${schema.min}` });
      if (schema.max !== undefined && value > schema.max) errors.push({ path, message: `must be <= ${schema.max}` });
      return value;
    }
    case 'boolean':
      if (typeof value !== 'boolean') errors.push({ path, message: 'must be a boolean' });
      return value;
    case 'enum':
      if (!schema.values.includes(value)) errors.push({ path, message: `must be one of ${schema.values.join(', ')}` });
      return value;
    case 'array': {
      if (!Array.isArray(value)) return errors.push({ path, message: 'must be an array' }), undefined;
      if (value.length > schema.max) errors.push({ path, message: `at most ${schema.max} items` });
      return value.map((v, i) => check(schema.items, v, `${path}[${i}]`, errors));
    }
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) return errors.push({ path, message: 'must be an object' }), undefined;
      const out = {};
      for (const [k, sub] of Object.entries(schema.fields)) {
        const r = check(sub, value[k], path ? `${path}.${k}` : k, errors);
        if (r !== undefined) out[k] = r;
      }
      return out; // unknown keys are dropped
    }
    default:
      throw new Error(`unknown schema type ${schema.type}`);
  }
}

export function validate(schema, value) {
  const errors = [];
  const out = check(schema, value, '', errors);
  if (errors.length) throw new ValidationError(errors);
  return out;
}
