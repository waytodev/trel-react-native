module.exports = {
  dependency: {
    platforms: {
      android: {
        sourceDir: "./android",
        packageImportPath: "import to.trel.reactnative.TrelNativePackage;",
        packageInstance: "new TrelNativePackage()",
      },
      ios: {},
    },
  },
};
