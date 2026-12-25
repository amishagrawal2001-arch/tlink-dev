import TerserPlugin from 'terser-webpack-plugin'

/**
 * How the code in the installers is compressed: no comments, no line breaks,
 * short names for variables and functions.
 *
 * Class names stay: the settings keep some of them (providerBlacklist holds
 * "<plugin>:<class name>") and a few places compare them.
 *
 * License comments of the libraries go to <file>.LICENSE.txt, which is packaged.
 */
export const compress = isDev => ({
    minimize: !isDev,
    minimizer: [
        new TerserPlugin({
            terserOptions: {
                keep_classnames: true,
                format: { comments: false },
            },
        }),
    ],
})
