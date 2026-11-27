// Only needed for the standalone typecheck in this repo. The BUSY app template already
// provides the real `listen` typing: do not copy this file into the template project.
declare function listen(event: 'input', handler: (event: never) => void): () => void;
