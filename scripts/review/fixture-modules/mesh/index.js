// Fixture stand-in for the DevHub-pro mesh module (split-browser AC-6): the cluster view asks
// /modules/mesh/peers; the real module runs `tailscale`, which a fixture must not touch.
// Answers with this machine alone and no peers. Synthetic data only.
const register = ({ router }) => {
  router.get('/peers', (_req, res) =>
    res.json({
      self: {
        name: 'demo-node',
        share: 'none',
        remote: false,
        version: 'fixture',
        protocol: 1,
        os: process.platform,
        sessions: 0,
        mainNode: 'demo-node',
      },
      peers: [],
    })
  );
};

export default { id: 'mesh', name: 'Mesh (fixture)', version: 'fixture', register };
