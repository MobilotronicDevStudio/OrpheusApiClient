# Code style

Code in Orpheus should read top to bottom. A person opening a file should see what it does first, in a few named steps, and find the detail of each step further in.

## Design

The aim is code a person can understand quickly. Someone new to the repo should be able to say what each class does in a sentence, and from that build a map of the whole system without reading every line. Every choice below serves that aim. Apply each one where it makes the code clearer, never for its own sake.

- **A class per job.** A job with state, steps or dependencies is a class with a name that says what it does, holding its state and its steps together. `ApiRequestRunner` sends requests, and each send is a `RequestRun`; `CollectionStore` loads and saves collections.

    ```ts
    export class ApiRequestRunner {
        public async run(request: ApiRequest, environment?: ApiEnvironment): Promise<ApiResponse> {
            const run = new RequestRun({ request, environment, executor: this.executor, scripts: this.scripts });
            return run.execute();
        }
    }
    ```

- **Functions where they are the natural fit.** A small, pure helper can stay a function, or join related helpers as static methods of an `XxxCommon` class (`ErrorCommon.messageOf`). What doesn't belong here is a function that builds and returns closures or an object literal: it hides state and behaviour where a reader can't see their shape. That is a class.
- **Separate concerns.** One class, one concern. A host only translates between its world and the code that does the work: an IPC handler, a CLI entry point or a Vue component reads the arguments, calls a method and returns the result. Decisions, file access and state live in classes that can be tested without Electron or a window.
- **Don't repeat.** Logic needed twice lives in one place. When two classes run the same steps, share them in whatever way reads most simply: a helper class both use, or a base class when they really are the same kind of thing.
- **Inherit when it makes sense.** Use a base class for a family that shares real behaviour, with `abstract` members for the steps each subclass must provide. Don't inherit only to reuse a helper.
- **Variants behind an interface.** Things that do the same job in different ways implement one interface, and the caller doesn't care which one it got: `NodeHttpExecutor`, `NtlmHttpExecutor` and `IpcRequestExecutor` are each a `RequestExecutor`. Interfaces are small and named for what they do, without an `I` prefix.
- **Encapsulate.** Keep a class's state private and its public surface small. Plain data models, which are saved to files and bound to the UI, are the exception: their fields are public, and changes that need rules go through their methods.
- **No hidden state.** No module-level variables and no `getXxx()` functions handing out a shared instance. Each process creates its long-lived objects once at start-up (`src/backend/index.ts`, `src/cli/index.ts`, the renderer's workspace) and passes them to whoever needs them. That is also what makes them easy to replace in a test.
- **Registries** are a module-level `const` dictionary plus a `registerXxx()` function.
- **Layers point one way.** `src/shared` imports nothing from `backend`, `ui` or `cli`. The renderer never imports the main process.

## Flow

- **A public method reads as a list of steps.** Each step is a private method whose name says what it does. Keep nesting to two levels.

    ```ts
    public async execute(request: HttpRequest): Promise<HttpResponse> {
        const prepared = this.prepareRequest(request);
        const response = await this.followRedirects(prepared);
        this.storeCookies(response);
        return this.toResponse(response);
    }
    ```

- **One file, one job.** When a file holds several concerns, each becomes its own class or module.

## Classes

- **Member order**, in `//#region` blocks: private (fields, then helpers), protected, constructor, public (getters, then methods).

    ```ts
    export class CollectionStore {
        //#region private
        private readonly files: CollectionFiles;

        private writeIndex(): Promise<void> { ... }
        //#endregion

        //#region constructor
        constructor(options: CollectionStoreOptions) {
            this.files = options.files;
            this.initialize();
        }
        //#endregion

        //#region public
        public get collections(): ApiCollection[] { ... }

        public async load(): Promise<void> { ... }
        //#endregion
    }
    ```

- **Constructors** assign fields and, when there is setup to do, call `this.initialize()`. They start no I/O and no processes: anything asynchronous is an explicit `load()` or `start()`. Take an options object when there are several values or some are optional; one or two required dependencies can be plain parameters.
- Interfaces are implemented with `implements`.

## Vue components

Components hold the template and the wiring. The logic lives in plain TypeScript classes under `src/ui/workspace/`.

- The class keeps its state in `private readonly state = reactive({ ... })` and exposes it through getters. Never wrap the instance itself in `reactive()`.
- Use TypeScript `private`, not `#private`. Wrap heavy objects (editors, jars) in `markRaw`.
- A method handed to a child as a callback is an arrow-function field, so `this` stays bound.
- A workspace object creates the long-lived classes and connects them, as the main process does at start-up. A component takes what it needs from there and doesn't wire classes to each other.
- A class that belongs to one component is created by it in `setup`, with what it needs passed in, and disposed when unmounted.

    ```vue
    <script setup lang="ts">
    const store = new CollectionStore({ files: window.orpheus, notify: message, t })
    onMounted(() => store.load())
    onBeforeUnmount(() => store.dispose())
    </script>
    ```

## Comments and types

- Keep comments to the minimum. Don't restate a name or list parameters and return values. Do write down what a function throws, behaviour a reader would not expect, and why something is done a certain way (security reasoning especially).
- New types use string-literal unions, not enums. A value with two shapes is a discriminated union, not one type with every field optional.

## Errors

- Log with context and rethrow. Don't swallow an error, unless the work was best-effort (cleaning up a temporary folder, reading a file that may not exist); then say why in a comment.
- Only the layer that shows a message to the user turns an error into text, with `ErrorCommon.messageOf`.

## Formatting

- File names are camelCase (`apiRequestRunner.ts`, `apiRequestRunner.test.ts`). Vue component files are the exception and stay PascalCase (`RequestWorkspace.vue`).
- Only classes, interfaces and types are PascalCase. Variables, functions and methods are camelCase.
- TypeScript uses 4 spaces, single quotes and semicolons. Vue files and tests use 2 spaces and no semicolons (see `.editorconfig`).
- No em dashes in code or comments.
