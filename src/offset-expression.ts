import { parse, type Expression } from 'acorn';

type Operand = 'value' | 'result.value';
type Evaluate = (offset: number) => number;

const math = { trunc: Math.trunc, floor: Math.floor, ceil: Math.ceil, abs: Math.abs, sign: Math.sign };
const arithmetic: Record<string, (left: number, right: number) => number> = {
  '+': (left, right) => left + right,
  '-': (left, right) => left - right,
  '*': (left, right) => left * right,
  '/': (left, right) => left / right,
  '%': (left, right) => left % right,
};

function evaluator(node: Expression, operand: Operand): Evaluate {
  switch (node.type) {
    case 'ParenthesizedExpression':
      return evaluator(node.expression, operand);
    case 'Literal': {
      const { value } = node;
      if (typeof value === 'number' && Number.isFinite(value)) return () => value;
      break;
    }
    case 'Identifier':
      if (node.name === operand) return offset => offset;
      break;
    case 'MemberExpression':
      if (operand === 'result.value' && !node.computed && !node.optional &&
          node.object.type === 'Identifier' && node.object.name === 'result' &&
          node.property.type === 'Identifier' && node.property.name === 'value') return offset => offset;
      break;
    case 'UnaryExpression': {
      if (node.operator !== '+' && node.operator !== '-') break;
      const inner = evaluator(node.argument, operand);
      return node.operator === '-' ? offset => -inner(offset) : inner;
    }
    case 'BinaryExpression': {
      if (!Object.hasOwn(arithmetic, node.operator) || node.left.type === 'PrivateIdentifier') break;
      const operation = arithmetic[node.operator];
      const left = evaluator(node.left, operand);
      const right = evaluator(node.right, operand);
      return offset => operation(left(offset), right(offset));
    }
    case 'CallExpression': {
      const { callee } = node;
      if (node.optional || callee.type !== 'MemberExpression' || callee.computed || callee.optional ||
          callee.object.type !== 'Identifier' || callee.object.name !== 'Math' ||
          callee.property.type !== 'Identifier' || !Object.hasOwn(math, callee.property.name) ||
          node.arguments.length !== 1 || node.arguments[0].type === 'SpreadElement') break;
      const operation = math[callee.property.name as keyof typeof math];
      const argument = evaluator(node.arguments[0], operand);
      return offset => operation(argument(offset));
    }
  }
  throw new Error('Offset refactor expression contains unsupported syntax');
}

export function offsetSpan(source: string) {
  const match = /\((result\.value|value) \/ 100 \| 0\)/.exec(source);
  if (!match || source.indexOf(match[0], match.index + match[0].length) !== -1) return;
  return {
    prefix: source.slice(0, match.index),
    suffix: source.slice(match.index + match[0].length),
    operand: match[1] as Operand,
  };
}

export function checkOffsetExpression(expression: string, operand: Operand, embedded = false) {
  if (Buffer.byteLength(expression) > 256 || /[\r\n\u2028\u2029]/.test(expression)) return;
  try {
    const program = parse('(' + expression + ')', {
      ecmaVersion: 'latest',
      preserveParens: true,
      onComment() { throw new Error('Comments are outside the offset expression scope'); },
    });
    const statement = program.body[0];
    if (program.body.length !== 1 || statement.type !== 'ExpressionStatement' || statement.expression.type !== 'ParenthesizedExpression') return;
    const { expression: inner } = statement.expression;
    // Earlier workers emitted direct Math calls. New edits always wrap the expression.
    if (embedded && inner.type !== 'ParenthesizedExpression' && inner.type !== 'CallExpression') return;
    const calculate = evaluator(inner, operand);

    // The pinned parser accepts signed HHMM offsets with HH in 00..19 and MM in 00..59.
    const int32 = new Int32Array(1);
    let tested = 0;
    let mismatches = 0;
    for (const sign of [-1, 1]) {
      for (let hours = 0; hours < 20; hours++) {
        for (let minutes = 0; minutes < 60; minutes++) {
          const offset = sign * (hours * 100 + minutes);
          int32[0] = offset / 100;
          const original = int32[0] * -60 - offset % 100;
          const candidate = calculate(offset) * -60 - offset % 100;
          tested++;
          if (!Object.is(original, candidate)) mismatches++;
        }
      }
    }
    return { passed: mismatches === 0, tested, mismatches };
  } catch {
    return;
  }
}
