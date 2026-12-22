import * as z from 'zod';
import { LIMITS } from '../src/config.ts';

// A list of three numbers instead of a tuple: not every model provider accepts tuple schemas.
const vec = z.array(z.number()).length(3);
const code = z.string().max(LIMITS.codeChars);

export interface ToolSpec {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  readOnly: boolean;
  timeoutMs: number;
}

const tool = (name: string, title: string, description: string, input: z.ZodRawShape, readOnly: boolean, seconds = 60): ToolSpec =>
  ({ name, title, description, input: z.object(input), readOnly, timeoutMs: seconds * 1000 });

/** Tools that run in the user's browser tab. The server only passes them on. */
export const TOOLS: ToolSpec[] = [
  tool('get_project', 'Read the project', 'The open project: model code, parameter values, parts with sizes, joints, imported files, open comments and recent versions.', {
    include_code: z.boolean().default(true),
  }, true),
  tool('write_model', 'Write the model', 'Replaces the whole model code and builds it. Returns the parts with sizes and volumes, or the error with a line number. Every successful build becomes a version the user can go back to.', {
    code: code.describe('The complete JavaScript module, see modelling_guide.'),
    message: z.string().max(300).describe('One short sentence for the version history: what changed and why. In the language of the user.'),
    project_name: z.string().max(80).optional().describe('Set it for a new design.'),
    new_project: z.boolean().default(false).describe('True when the user asks for a new, unrelated object. The open project is kept and a new one is started.'),
  }, false, 90),
  tool('edit_model', 'Edit the model', 'Changes parts of the model code by exact text replacement and builds it. Cheaper than write_model for small changes.', {
    edits: z.array(z.object({ old_text: z.string().min(1).max(20_000).describe('Must occur exactly once in the current code.'), new_text: z.string().max(50_000) })).min(1).max(30),
    message: z.string().max(300).describe('One short sentence for the version history, in the language of the user.'),
  }, false, 90),
  tool('set_parameters', 'Change sizes', 'Sets parameter values like the sliders do and rebuilds.', {
    values: z.record(z.string(), z.union([z.number(), z.boolean(), z.string()])),
  }, false, 90),
  tool('view_model', 'Look at the model', 'Renders the model as a picture. Look at it after every change.', {
    view: z.enum(['iso', 'front', 'back', 'left', 'right', 'top', 'bottom', 'current']).default('iso').describe('"current" is what the user sees right now.'),
    direction: vec.optional().describe('Look along this direction instead of a named view, for example [1, 1, -0.5].'),
    explode: z.number().min(0).max(1.5).default(0).describe('0 is assembled, 1 is an exploded view.'),
    hide: z.array(z.string()).default([]).describe('Part names to leave out.'),
  }, true),
  tool('check_printability', 'Check printability', 'Checks every printed part (closed solid, thinnest wall, overhangs, size, best orientation) and how the parts fit: overlaps, play between moving parts, and collisions while joints move.', {
    min_wall: z.number().min(0.2).max(10).default(1.2).describe('mm'), min_gap: z.number().min(0).max(5).default(0.2).describe('Play between moving parts in mm.'),
    overhang_degrees: z.number().min(20).max(80).default(45),
  }, true, 120),
  tool('simulate_motion', 'Simulate motion', 'Runs rigid body physics with the joints of the model: gravity, motors, a push or a drop. Reports joint travel, whether it tips over, which parts touch, and shows pictures of the start, middle and end.', {
    motors: z.record(z.string(), z.number()).default({}).describe('Speed by joint name: rpm for hinges, mm/s for slides.'),
    hold_base: z.boolean().default(false).describe('True if the base is screwed down.'), gravity: z.boolean().default(true),
    push: z.object({ direction: z.enum(['-x', '+x', '-y', '+y']), speed_mm_s: z.number().min(1).max(3000) }).optional(),
    drop_mm: z.number().min(0).max(2000).default(0), seconds: z.number().min(0.5).max(10).default(3),
  }, true, 180),
  tool('stress_test', 'Stress test', 'Estimates with linear finite elements where a part bends or breaks. Uses the loadCase of the model unless you give other faces or forces. Reports safety factor, movement and the weakest spot, with a picture.', {
    held_near: z.array(vec).max(20).optional().describe('Points on the faces that are held still, in model coordinates.'), loaded_near: z.array(vec).max(20).optional().describe('Points on the faces the force acts on.'),
    force: vec.optional().describe('Total force in newtons, for example [0, 0, -50] for about 5 kg hanging down.'),
    material: z.enum(['PLA', 'PETG', 'ABS', 'ASA', 'PA12', 'TPU', 'Plywood', 'MDF', 'Beech', 'Acrylic', 'Cardboard', 'Aluminium', 'Steel']).optional().describe('Default: the material of the part.'),
    infill_percent: z.number().min(5).max(100).optional(), skin_mm: z.number().min(0.4).max(10).optional().describe('Thickness of the solid outer walls of a print.'),
    layers: z.enum(['z', 'best', 'x', 'y', 'none']).optional().describe('Direction in which printed layers are stacked. "best" is what check_printability suggests.'),
    whole_assembly: z.boolean().default(false).describe('Test all parts as if joined where they touch.'), detail: z.enum(['quick', 'normal', 'fine']).default('normal'),
  }, true, 280),
  tool('get_comments', 'Read pinned comments', 'Comments the user pinned to places on the model, with part, face, position and text.', {
    wait_seconds: z.number().int().min(0).max(45).default(0).describe('Wait this long for a new comment if none is open.'),
    include_done: z.boolean().default(false),
  }, true, 60),
  tool('resolve_comment', 'Close a comment', 'Marks a pinned comment as done and shows the user a short reply next to it.', {
    id: z.string(), reply: z.string().max(1000).describe('What you did, in the language of the user.'),
  }, false),
  tool('get_references', 'Look at reference pictures', 'Photos and sketches the user added to the project.', {}, true),
  tool('list_versions', 'List versions', 'The version history, newest first.', { limit: z.number().int().min(1).max(100).default(20) }, true),
  tool('restore_version', 'Restore a version', 'Brings back an earlier version. The current one stays in the history.', { id: z.string() }, false, 90),
];
