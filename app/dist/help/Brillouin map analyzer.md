This is a small utility to analyze the maps produced by the LightMachinery Brillouin microscopy system.

The main window is split in several sections: Slices/stacks, Batch processing and Exports on the right, the main viewer in the middle, with a tabbed interface below (maps, stats and image setup) and tools on the right.

![](images/Pasted%20image%2020261213160509.png)

## Workflow

The workflow consists in
- Load an image or stack (Open Folder)
- Segment the image
- Review and export

## Loading images/stacks

Click on the  ![85](images/Pasted%20image%2020261213160718.png)  button and load the _root_ of your folder. Any dataset contained inside (using LightMachinery's naming) will be loaded on the side panel

![](images/Pasted%20image%2020261213160839.png)

The software automatically detects if they are single images, a single stack or several stacks together, using the x,y stage and z depth metadata from the dataset. The stacks are collapsible, and you can only visualize one slice at a time.

The software will let you know if there are any issues.
![69](images/Pasted%20image%2020261213161104.png) means that the dataset is incomplete (skipped rows, etc).
![117](images/Pasted%20image%2020261213161144.png) means that the slice hasn't been segmented yet.
![77](images/Pasted%20image%2020261213161219.png) means that you need to review (optional) before exporting, this won't prevent you from exporting data.
![76](images/Pasted%20image%2020261213161248.png) means that the slice has been already review and it's ready to export.

Note that all those flags does not limit the functionality, are just for the user to check the status of the slices.

## Image viewer

The core of the app is the image viewer, where you can load maps and/or brightfield images, and do automatic/manual segmentation.

The window has a series of settings on top:

![700](images/Pasted%20image%2020261213162114.png)

__Fit__ fit the images to the current viewport. You can resize the viewport using the drag handle on the bottom of the window.

__Show BF image__ shows the captured brightfield image, if there is any. If you haven't capture an image of it's just a dark field, the software will detect it and disable this field.

__Crop to scan area__ Automatically crops the field according to the yellow ROI made by LabVIEW.

__Show cell centres__ Show the theoretical spot where the laser did the measurement

__Mask__ shows/hides the manual masks drawn by the user

__Regions__ Draw the grid and the segmented areas.

__Classic style__ Switches between two different colour schemes, to the user's taste.

You can navigate the images zooming with the mouse wheel and panning with the middle mouse button.

## Maps tab

Below the viewer, the actual Brillouin maps are shown (Shift, FWHM, amplitude). Clicking on each map shows them in the viewer. 
![](images/Pasted%20image%2020261213174737.png)

On the top right, the Stack/Slice toggle shows the colormap adjusted by slice or by stack, and you can select different colormaps in the dropdown menu. The available colormaps are Viridis, Cividis, Turbo and perceptual Grayscale. These colormaps are available throughout the app.

Any segmentation done in the main window is reflected in these maps as well.

## Stats tab

![](images/Pasted%20image%2020261213174944.png)

The stats tab shows realtime data about the segmentations. On the left table, you get the segmented regions (foreground, background), the parameter and the median, and Q1-Q3 quartil values, the mean and standard deviation, the number of points analyzed and the NaN (non-valid) points of each region.

The right part shows realtime box-and-whiskers graph of both regions, selectable for Shift, FWHM and amplitude, with a short description of the values shown.

## Image setup

![](images/Pasted%20image%2020261213175247.png)

This tab is to adjust the brightfield image. On the left, you can zoom and move the brightfield in relation to the maps, in case the automatic calibration does not work. The software is also reading the calibration values from the LabVIEW saved screenshot and the dimensions of the map grid (size, step, flags)



