## Brillouin Map Analyzer

This is a vite typescript app for the analysis of the maps produced by the LightMachinery Brillouin Hyperfine Spectrometer and its LabVIEW control software.

This software loads the folders produced by LabVIEW and presents the user with a calibrated brightfield image (if saved), the individual spectra, the shift, FWHM and amplitude maps with their respective x,y and z coordinates and the corresponding metadata.

You can use this software to analyze larger datasets instead of wrangling with excel and prism.

![alt text](app/dist/help/img/overview-shift.webp)

This app lets you analyze individual slices (scans), stacks or whole datasets at once, explore individual spectrums, and generate simple statistics, mostly box-and-whiskers graphs, with potentially more graph types in the future and reproducible R or python exports for your own use, feedback is welcome!

![alt text](app/dist/help/img/spectrum.webp)

It also lets you explore volumetric 3D renderings of stacks, and segment regions directly in the viewer.

![alt text](app/dist/help/img/voxel3d.webp)


You can also export publication-quality figures of the consolidated data from the stacks


![alt text](app/dist/help/img/comparison-light.webp)


Free to use, open source. Developed at the Microenvironments for Medicine group at IBEC Barcelona.