// A workflow provider whose callback starts a timer that throws a text (no stack names this file)
export default {
  id: 'flow',
  name: 'Flow',
  workflow: {
    apiVersion: 1,
    name: 'Flow',
    stages: [{ id: 'auto', label: 'Auto' }],
    annotate() {
      setTimeout(() => {
        throw 'annotate timer';
      }, 5);
      return null;
    },
  },
  register() {},
};
